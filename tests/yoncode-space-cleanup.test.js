'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createService } = require('../src/service');
const { EgoAdapter } = require('../src/ego');
const { CLEANUP_GRACE_MS } = require('../src/yoncode-space-cleanup');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoncode-space-'));
  const services = [];
  const scheduled = [];
  const closedSpaces = [];
  let now = 1000000;
  t.after(() => {
    for (const service of services) service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    dataDir, scheduled, closedSpaces, advance: ms => { now += ms; }, now: () => now,
    open(yoncodeCleanup = true) {
      const service = createService({
        dataDir, yoncodeCleanup, clock: () => now, waitMs: 100, lowMemory: () => false, reclaimPressure: () => false,
        startCleanupWorker: (_, runId) => { scheduled.push(runId); return process.pid; },
        egoAdapter: {
          run: async ({pageAllowance}) => ({ state: 'succeeded', spaceId: 41, result: { ready: true }, executionStopped: true,
            pageUsage: {agentPages: 1, userPages: 0, allowance: pageAllowance, overLimit: false} }),
          finish: async cleanup => {
            closedSpaces.push(cleanup.spaceId);
            return { state: 'succeeded', executionStopped: true, finishDispatched: true };
          }
        }
      });
      services.push(service);
      return service;
    }
  };
}

async function start(service) {
  const { runId } = service.begin({
    requestId: 'begin', goal: 'Read', url: 'https://example.test/',
    criteria: [{ id: 'ready', path: 'ready', equals: true }]
  });
  const read = await service.browserRun({
    runId, requestId: 'read', purpose: 'observe', code: 'return { ready: true };'
  });
  return { runId, requestId: 'finish', outcome: 'succeeded',
    verification: [{ criterionId: 'ready', observationId: read.observationId }] };
}

test('pressure shortens only a safe, explicit hand-back and releases session-only references', async t => {
  for (const keepPages of [undefined, ['p1'], []]) {
    const f = fixture(t), service = f.open();
    service.lowMemory = () => true;
    const args = await start(service);
    await service.finish({ ...args, keepPages });
    const run = service.run(args.runId);
    assert.equal(service.scriptBriefings.has(args.runId), false);
    assert.equal(service.yoncodeRuns.has(args.runId), false);
    const released = keepPages?.length === 0;
    assert.equal(run.cleanup.dueAt, released ? f.now() : null);
    assert.equal(!!run.cleanup.checkIdlePages, released);
    await service.flushDeferredCleanup(args.runId);
    assert.equal(f.closedSpaces.length, released ? 1 : 0);
    assert.ok(service.executions(args.runId)[0].observationId);
  }
});

test('the host rechecks memory during grace without taking over retained or continued spaces', async t => {
  const f = fixture(t), client = f.open(), host = f.open(false);
  const args = await start(client);
  await client.finish({ ...args, keepPages: [] });
  host.reclaimPressure = () => true;
  f.advance(4999);
  await host.flushDeferredCleanup(args.runId);
  assert.deepEqual(f.closedSpaces, []);
  f.advance(1);
  const run = host.run(args.runId);
  assert.equal(host.canShortenGrace({ ...run, reservedPages: 1 }), false);
  assert.equal(host.canShortenGrace({ ...run, spaceOwnerId: 'another' }), false);
  assert.equal(host.canShortenGrace({ ...run, cleanup: { ...run.cleanup, keep: ['p1'] } }), false);
  await require('../src/yoncode-space-cleanup').cleanupAfterHost(host, args.runId);
  assert.deepEqual(f.closedSpaces, [41]);
  assert.equal(host.run(args.runId).cleanup.checkIdlePages, true);
});

test('a protected first hand-back does not block a safe second one', async t => {
  const f = fixture(t), client = f.open();
  const open = requestId => client.begin({requestId, goal:'lookup', url:'https://example.test/'}).runId;
  const read = runId => client.browserRun({runId, requestId:'read', purpose:'observe', code:'return 1'});
  const first = open('first'), second = open('second');
  for (const runId of [first, second]) {
    await read(runId);
    await client.finish({runId, requestId:'end', outcome:'cancelled', keepPages:[]});
    f.advance(1);
  }
  client.ego.finish = async c => ({state:c.runId === first ? 'failed' : 'succeeded',
    executionStopped:true, finishDispatched:c.runId !== first});
  const third = open('third');
  await read(third);
  assert.equal(client.run(first).cleanup.state, 'failed');
  assert.equal(client.run(second).cleanup.state, 'succeeded');
  assert.equal(client.run(third).sequence, 1);
});

test('pressure never retires a mixed, edited or unreadable space', async () => {
  const { canReleaseSpace } = await import('../scripts/ego-memo.mjs');
  const tabs = [{ label: 'p1', openedBy: 'agent' }];
  const task = { tabs: async () => tabs, page: label => ({ evaluate: async () => label === 'p1' }) };
  assert.equal(await canReleaseSpace(task), true);
  tabs.push({ label: 'p2', openedBy: 'agent' });
  assert.equal(await canReleaseSpace(task), false);
  tabs[1].openedBy = 'unknown';
  assert.equal(await canReleaseSpace(task), false);
  tabs.pop();
  task.page = () => { throw new Error('inaccessible'); };
  assert.equal(await canReleaseSpace(task), false);
});

test('only cold starts wait under memory pressure; duplicate requests and disconnected waiters never dispatch twice', async t => {
  const host = fixture(t).open(false);
  const launches = [];
  host.ego.run = () => new Promise(resolve => launches.push(resolve));
  const session = () => createService({ sharedHost: host, waitMs: 0 });
  const a = session(), b = session(), c = session(), d = session();
  const begin = (service, key) => service.begin({ requestId: key, goal: 'inspect', url: 'https://example.test/' }).runId;
  const read = (service, runId, requestId = 'read') => service.browserRun({ runId, requestId, purpose: 'observe', code: 'return 1' });
  const first = begin(a, 'a'), second = begin(b, 'b'), third = begin(c, 'c'), fourth = begin(d, 'd');
  const one = await read(a, first);
  const two = await read(b, second);
  assert.equal(launches.length, 2);
  c.lowMemory = d.lowMemory = () => true;
  const three = await read(c, third);
  assert.equal(three.state, 'queued');
  assert.equal((await read(c, third)).executionId, three.executionId);
  const four = await read(d, fourth);
  d.close();
  assert.equal(launches.length, 2);
  const finish = async (n, view) => {
    launches[n]({ state: 'succeeded', spaceId: n + 10, executionStopped: true, pageUsage: { agentPages: 1 } });
    await host.pending.get(view.executionId);
  };
  await finish(0, one);
  a.lowMemory = () => true;
  const warm = await read(a, first, 'another');
  assert.equal(warm.state, 'running');
  await finish(2, warm);
  await finish(1, two);
  assert.equal(launches.length, 4);
  await finish(3, three);
  await host.pending.get(four.executionId);
  assert.equal(host.executions(fourth)[0].error.code, 'DISPATCH_NOT_STARTED');
  assert.equal(host.spaceStarts.size, 0);
  assert.equal(launches.length, 4);
  a.close(); b.close(); c.close();
});

test('one agent shares two pages across runs; another agent and a continuation retain their own rights', async t => {
  const f = fixture(t);
  const a = f.open(), b = f.open();
  const begin = (service, key, extra = {}) => service.begin({requestId:key,goal:key,url:'https://example.test/',criteria:[],...extra}).runId;
  const read = (service, runId, key) => service.browserRun({runId, requestId:key, purpose:'observe',code:'return 1'});
  const one = begin(a,'one'), two = begin(a,'two'), three = begin(a,'three');
  assert.equal((await read(a,one,'r1')).pageUsage.allowance,2);
  assert.equal((await read(a,two,'r2')).pageUsage.allowance,1);
  await assert.rejects(read(a,three,'r3'),{code:'EGO_PAGE_LIMIT'});
  assert.equal(a.run(three).sequence,0);
  assert.equal((await read(b,begin(b,'independent'),'other')).pageUsage.allowance,2);
  await a.finish({runId:one,requestId:'end-one',outcome:'cancelled',keepPages:[]});
  const next = begin(a,'next',{continueFromRunId:one});
  await assert.rejects(read(a,three,'r3'),{code:'EGO_PAGE_LIMIT'});
  assert.equal((await read(a,next,'r4')).pageUsage.allowance,1);
  await read(a,one,'r1'); // Idempotent replay must not replace the successor's reservation.
  await assert.rejects(read(a,three,'r3'),{code:'EGO_PAGE_LIMIT'});
  await a.finish({runId:next,requestId:'end-next',outcome:'cancelled',keepPages:[]});
  await a.flushDeferredCleanup(next);
  assert.equal(f.closedSpaces.length,0);
  f.advance(CLEANUP_GRACE_MS);
  await a.flushDeferredCleanup(next);
  assert.equal((await read(a,three,'r3')).pageUsage.allowance,1);
});

test('OpenAPI reads and writes at capacity do not borrow or reclaim an Ego page', async t => {
  const f = fixture(t), service = f.open();
  const begin = requestId => service.begin({ requestId, goal: '查询数据',
    url: 'https://erp.example.test/nccloud/', domain_tag: '高级版' }).runId;
  for (const key of ['first', 'second']) {
    await service.browserRun({ runId: begin(key), requestId: key, purpose: 'observe', code: 'return 1' });
  }
  const runId = begin('data');
  const result = await service.browserRun({ runId, requestId: 'api', purpose: 'observe',
    businessTool: 'ncc_api_query', args: { code: 'example' }, memo: false },
    { read: async () => ({ count: 3 }) });
  assert.ok(result.observationId);
  assert.equal(result.result.count, 3);
  const write = await service.browserRun({ runId, requestId: 'edit', purpose: 'execute',
    businessTool: 'ncc_api_execute', args: { apiId: 'header' }, memo: false },
    { write: async () => ({ readbackRequired: true }), body: { memo: 'updated' } });
  assert.equal(write.state, 'succeeded');
  assert.equal(write.observationId, undefined);
  assert.equal(service.run(runId).spaceId, null);
  assert.equal(service.run(runId).reservedPages, undefined);
  assert.equal(service.pageRuns.size, 2);
  assert.equal(f.closedSpaces.length, 0);
});

test('an edited space remains charged until a checked cleanup can finish', async t => {
  const f = fixture(t), service = f.open();
  service.lowMemory = () => true;
  const args = { ...await start(service), keepPages: [] };
  const checks = [];
  service.ego.finish = async cleanup => {
    checks.push(cleanup.checkIdlePages);
    return checks.length === 1
      ? { state: 'failed', executionStopped: true, finishDispatched: false,
          error: { code: 'EGO_TASK_SPACE_NOT_IDLE', mayHaveLateEffects: false } }
      : { state: 'succeeded', executionStopped: true, finishDispatched: true };
  };
  await service.finish(args);
  await service.flushDeferredCleanup(args.runId);
  assert.equal(service.pageAllowance({ name: 'other' }), 1);
  await service.finish({ ...args, requestId: 'checked-again', retryCleanup: true });
  assert.deepEqual(checks, [true, true]);
  assert.equal(service.pageAllowance({ name: 'other' }), 2);
});

test('a third run can reclaim an explicitly surrendered space but not a retained one', async t => {
  const f = fixture(t), service = f.open();
  const begin = requestId => service.begin({requestId,goal:'inspect',url:'https://example.test/',criteria:[]}).runId;
  const read = runId => service.browserRun({runId,requestId:'read',purpose:'observe',code:'return 1'});
  const a = begin('a'), b = begin('b'), c = begin('c');
  await read(a);
  await service.finish({runId:a,requestId:'keep',outcome:'cancelled',keepPages:['p1']});
  await read(b);
  await service.finish({runId:b,requestId:'release',outcome:'cancelled',keepPages:[]});
  assert.equal((await read(c)).pageUsage.allowance,1);
  assert.equal(service.run(a).cleanup.state,'deferred');
  assert.equal(service.run(b).cleanup.state,'succeeded');
  await read(c);
  assert.equal(f.closedSpaces.length,1);
  assert.equal(service.run(c).sequence,1);
});

test('an unfinished launch reserves before another run can spend the same pages', async t => {
  const a = fixture(t).open(false);
  const begin = requestId => a.begin({requestId,goal:'read',url:'https://example.test/',criteria:[]}).runId;
  const first = begin('first'), second = begin('second');
  const read = runId => a.browserRun({runId,requestId:'step',purpose:'observe',code:'return 1'}, {waitMs:0});
  const launch = Promise.withResolvers();
  a.ego.run = () => launch.promise;
  const pending = await read(first);
  await assert.rejects(read(second),{code:'EGO_PAGE_LIMIT', executionStarted:false});
  launch.resolve({state:'succeeded',spaceId:42,executionStopped:true,pageUsage:{agentPages:2}});
  await a.pending.get(pending.executionId);
  await assert.rejects(read(second),{code:'EGO_PAGE_LIMIT'});
  await a.finish({runId:first,requestId:'end',outcome:'cancelled'});
  assert.notEqual((await read(second)).error?.code,'EGO_PAGE_LIMIT');
});

test('FIFO rotates by creation label, skips edits, and never loses a tab on failed creation', async () => {
  const {install, pageUsage} = await import('../scripts/ego-memo.mjs');
  const tabs = [{openedBy:'unknown',label:'user'}, {openedBy:'agent',label:'p10'}, {openedBy:'agent',label:'p2'}];
  let fail = true, pinned = false, next = 11;
  const task = {
    tabs: async () => tabs,
    page(label) {
      return {label, evaluate: async () => label !== 'p10',
        close: async () => tabs.splice(tabs.findIndex(tab => tab.label === label), 1)};
    },
    async newPage() {
      if (fail) throw new Error('create failed');
      const label = 'p' + next++;
      tabs.push({label,openedBy:'agent'});
      return this.page(label);
    }
  };
  await install({}, {task, memo:false, pageAllowance:2, canRotate:async () => !pinned});
  await assert.rejects(task.newPage(), /create failed/);
  assert.equal(tabs.length,3);
  fail = false;
  assert.equal((await task.newPage()).label,'p11');
  assert.equal((await task.newPage()).label,'p12');
  assert.deepEqual(tabs.map(t => t.label),['user','p10','p12']);
  pinned = true;
  await assert.rejects(task.newPage(),{code:'EGO_PAGE_LIMIT'});
  pinned = false;
  tabs.push({openedBy:'agent',label:'p13'});
  assert.equal((await pageUsage(task,2,false)).overLimit,true);
  const usage = await pageUsage(task,2,true);
  assert.deepEqual(usage.closed,['p2','p11','p12']);
  assert.equal(usage.defaultPage,'p13');
  assert.deepEqual(tabs.map(t => t.label),['user','p10','p13']);
});

test('page guard covers parallel calls with memo off and leaves user tabs alone', async () => {
  const {install, pageUsage} = await import('../scripts/ego-memo.mjs');
  const tabs = [{openedBy:'agent'}, {openedBy:'unknown'}];
  const task = {tabs:async()=>tabs, async newPage(){tabs.push({openedBy:'agent'});return {};}};
  await install({}, {task, memo:false, pageAllowance:2});
  const results = await Promise.allSettled([task.newPage(),task.newPage()]);
  assert.deepEqual(results.map(x=>x.status),['fulfilled','rejected']);
  assert.equal(results[1].reason.code,'EGO_PAGE_LIMIT');
  await assert.rejects(task.newPage(),{code:'EGO_PAGE_LIMIT'});
  assert.deepEqual(await pageUsage(task,2),{agentPages:2,userPages:1,allowance:2,overLimit:false});
  tabs.pop();
  await task.newPage();
  assert.equal(tabs.length,3);
});

test('a finished child lookup can expire while the YonCode session stays open', async t => {
  const f = fixture(t);
  const service = f.open();
  const { runId } = await start(service);
  const result = await service.finish({ runId, requestId: 'failed-read', outcome: 'failed' },
    { startContinuationWindow: true });
  assert.equal(result.cleanup.dueAt, f.now() + CLEANUP_GRACE_MS);
  await service.flushDeferredCleanup(runId);
  assert.deepEqual(f.closedSpaces, []);
  f.advance(CLEANUP_GRACE_MS);
  await service.flushDeferredCleanup(runId);
  assert.deepEqual(f.closedSpaces, [41]);
});

test('YonCode starts a 30-second deadline at session end and cleans once across processes', async t => {
  const f = fixture(t);
  const original = f.open();
  const request = await start(original);
  const result = await original.finish(request);
  assert.equal(result.state, 'completed');
  assert.equal(result.cleanup.state, 'deferred');
  assert.equal(result.cleanup.dueAt, null);
  await original.finish(request);
  const unrelated = f.open();
  const independent = unrelated.begin({ requestId: 'unrelated', goal: 'Another task',
    url: 'https://example.test/', criteria: [] });
  assert.equal(independent.spaceId, null);
  const firstWorker = f.open(false);
  const secondWorker = f.open(false);
  f.advance(600000);
  await firstWorker.flushDeferredCleanup(request.runId);
  assert.deepEqual(f.closedSpaces, []);
  original.close();
  assert.equal(firstWorker.run(request.runId).cleanup.dueAt, null);
  firstWorker.updateCleanupDeadline(request.runId, { attemptId: 'active', endedAt: null });
  f.advance(45_000);
  await firstWorker.flushDeferredCleanup(request.runId);
  assert.deepEqual(f.closedSpaces, []);
  // Even a replacement worker that cannot reach Kanban must preserve the linked space.
  assert.equal(secondWorker.run(request.runId).cleanup.attemptId, 'active');
  for (const handoff of [null, { unmatched: true }]) {
    assert.equal(secondWorker.updateCleanupDeadline(request.runId, handoff).dueAt, null);
  }
  assert.equal(firstWorker.updateCleanupDeadline(request.runId, { attemptId: 'active', endedAt: f.now() }).dueAt,
    f.now() + 30_000);
  f.advance(CLEANUP_GRACE_MS - 1);
  await firstWorker.flushDeferredCleanup(request.runId);
  assert.deepEqual(f.closedSpaces, []);
  f.advance(1);
  assert.throws(() => unrelated.begin({ requestId: 'past-deadline', goal: 'Continue',
    continueFromRunId: request.runId, url: 'https://example.test/', criteria: [] }), { code: 'SPACE_UNAVAILABLE' });
  await Promise.all([firstWorker.flushDeferredCleanup(request.runId), secondWorker.flushDeferredCleanup(request.runId)]);
  assert.deepEqual(f.closedSpaces, [41]);
  assert.deepEqual(f.scheduled, [request.runId]);
  assert.equal(secondWorker.run(request.runId).cleanup.state, 'succeeded');
});

test('a follow-on run claims the space atomically and a second claimant is refused', async t => {
  const f = fixture(t);
  const original = f.open();
  const request = await start(original);
  await original.finish(request);
  original.close();

  const next = f.open();
  const args = { requestId: 'claim', continueFromRunId: request.runId, goal: 'Continue',
    url: 'https://example.test/next', criteria: [] };
  assert.throws(() => next.begin({ ...args, url: 'https://other.test/' }), { code: 'SPACE_SCOPE_MISMATCH' });
  const successor = next.begin(args);
  assert.equal(successor.spaceId, 41);
  assert.equal(successor.continuedFromRunId, request.runId);
  assert.equal(next.begin(args).runId, successor.runId);
  assert.throws(() => next.begin({ ...args, requestId: 'claim-again' }), { code: 'SPACE_UNAVAILABLE' });
  f.advance(CLEANUP_GRACE_MS);
  await next.flushDeferredCleanup(request.runId);
  assert.deepEqual(f.closedSpaces, []);
  assert.equal(next.run(request.runId).cleanup.continuedByRunId, successor.runId);
  assert.equal(next.run(request.runId).state, 'completed');
});

test('a quiet run without handoff is parked on graceful disconnect without inventing a business outcome', async t => {
  const f = fixture(t);
  const original = f.open();
  const { runId } = await start(original);
  original.close();
  const worker = f.open(false);
  assert.equal(worker.run(runId).cleanup.state, 'deferred');
  const disconnectedAt = f.now();
  f.advance(1000);
  assert.equal(worker.updateCleanupDeadline(runId, { unmatched: true }).dueAt, disconnectedAt + CLEANUP_GRACE_MS);
  f.advance(CLEANUP_GRACE_MS);
  await worker.flushDeferredCleanup(runId);
  const run = worker.run(runId);
  assert.equal(run.state, 'needs_verification');
  assert.equal(run.cleanup.state, 'succeeded');
  assert.equal(run.feedback, undefined);
});

test('a real worker follows the linked attempt across a disconnect until Kanban reports completion', async t => {
  const f = fixture(t);
  const service = f.open();
  const request = await start(service);
  await service.finish(request);
  const run = service.run(request.runId);
  const doneAt = Date.now();
  const stamp = new Date(doneAt).toISOString();
  const attempt = { id: 'attempt', status: 'RUNNING', createdAt: stamp, updatedAt: stamp };
  // Keep the fixture timestamps ordered so the child can find the exact handoff.
  run.createdAt = doneAt - 2000;
  run.feedback.submittedAt = doneAt - 1000;
  attempt.createdAt = new Date(doneAt - 3000).toISOString();
  service.store.put('run', run.runId, run);
  const home = path.join(f.dataDir, 'home');
  fs.mkdirSync(path.join(home, '.yoncode'), { recursive: true });
  const routes = {
    '/api/projects': [{ id: 'project' }],
    '/api/projects/project/tasks': [{ id: 'task', updatedAt: stamp }],
    '/api/tasks/task/attempts': [attempt],
    '/api/attempts/attempt': attempt,
    '/api/attempts/attempt/logs': [{ sessionUpdate: 'tool_call', title: 'mcp__browser-ai__run_finish',
      rawInput: JSON.stringify({ runId: run.runId, requestId: request.requestId }) }]
  };
  const server = createServer((req, res) => res.end(JSON.stringify(routes[req.url] ?? null)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  fs.writeFileSync(path.join(home, '.yoncode', 'kanban-server.json'), JSON.stringify({ port: server.address().port }));
  const launch = "const [modulePath, dir, id] = process.argv.slice(1);" +
    "process.stdout.write(String(require(modulePath).startCleanupWorker(dir, id)))";
  const host = spawn(process.execPath, ['-e', launch, require.resolve('../src/yoncode-space-cleanup'), f.dataDir, run.runId], {
    env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
  });
  let pidText = '';
  host.stdout.on('data', chunk => { pidText += chunk; });
  const [code] = await once(host, 'close');
  assert.equal(code, 0);
  const pid = Number(pidText);
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  try {
    const reader = f.open(false);
    for (let i = 0; i < 50 && !reader.run(run.runId).cleanup.attemptId; i++) await delay(100);
    assert.equal(reader.run(run.runId).cleanup.attemptId, 'attempt');
    service.close();
    assert.equal(reader.run(run.runId).cleanup.dueAt, null);
    attempt.status = 'COMPLETED';
    attempt.updatedAt = new Date(Date.now()).toISOString();
    for (let i = 0; i < 80 && reader.run(run.runId).cleanup.dueAt == null; i++) await delay(100);
    assert.equal(reader.run(run.runId).cleanup.dueAt, Date.parse(attempt.updatedAt) + 30_000);
  } finally {
    // This isolated child is still waiting on the test's 30-second deadline.
    try {
      process.kill(pid);
      for (let i = 0; i < 100; i++) {
        await delay(20);
        process.kill(pid, 0);
      }
      throw Error('Test worker did not exit');
    } catch (error) { if (error.code !== 'ESRCH') throw error; }
    server.close();
  }
});

test('deferred close and continuation check the space identity before attaching', async t => {
  const f = fixture(t);
  const adapter = new EgoAdapter({ command: path.join(f.dataDir, 'not-installed.exe') });
  for (const method of ['finish', 'run']) {
    const directory = path.join(f.dataDir, method);
    await adapter[method]({ runId: 'run-guard', executionId: 'execution-guard', spaceId: 41,
      name: 'browser-ai:run-guard', directory, code: 'return null;', dueAt: method === 'finish' ? 100 : undefined,
      verifySpaceIdentity: method === 'run' });
    const source = fs.readFileSync(path.join(directory, 'round.mjs'), 'utf8');
    assert.match(source, /"verifySpaceIdentity":true/);
    assert.match(source, /space.id === config.spaceId && space.name === config.name/);
    assert.match(source, /config.mode === 'finish' && \(original.ownership !== 'agent' \|\| original.pinned === true\)/);
    assert.ok(source.indexOf('await listTaskSpaces()') < source.indexOf('await taskSpace('));
  }
});

test('a shared data directory does not launch a second worker while the recorded worker lives', async t => {
  const f = fixture(t);
  const original = f.open();
  const request = await start(original);
  await original.finish(request);
  original.ensureSpaceCleanupWorker(request.runId);
  const anotherMcp = f.open();
  anotherMcp.ensureSpaceCleanupWorker(request.runId);
  assert.equal(original.run(request.runId).cleanup.workerPid, process.pid);
  assert.deepEqual(f.scheduled, [request.runId]);
});
