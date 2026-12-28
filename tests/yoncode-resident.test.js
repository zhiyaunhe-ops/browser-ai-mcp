'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createService } = require('../src/service');
const { retirePrevious } = require('../src/yoncode-resident');

test('only busy predecessors are rechecked after the last client disconnects', async () => {
  const probes = [], retries = [];
  let busy = true;
  const hosts = retirePrevious(async version => {
    probes.push(version);
    if (version === 'v45') return { draining: !busy };
    if (version === 'v40') return { draining: true };
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  }, later => retries.push(later));
  hosts.scan('execution');
  hosts.scan('dsh');
  assert.equal(probes.includes(true), false);
  hosts.scan('yoncode');
  hosts.scan('yoncode');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes.length, new Set(probes).size);
  assert.equal(probes.includes(true), true);
  assert.equal(hosts.remaining, 1);
  assert.equal(retries.length, 1);
  busy = false;
  await retries.shift()();
  assert.equal(probes.at(-1), 'v45');
  assert.equal(hosts.remaining, 0);
  assert.equal(retries.length, 0);
});

const binary = process.env.BROWSER_AI_TEST_STDIO || join(__dirname, '../native/target/release/browser-ai-stdio.exe');
for (const mode of ['Node', 'native', 'mixed']) test(
  mode + ' stdio clients share the host but not protocol state', {
    skip: process.platform !== 'win32' || (mode !== 'Node' && !process.env.BROWSER_AI_TEST_STDIO && !existsSync(binary)), timeout: 30000
  }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'browser-resident-'));
  const env = { ...process.env, BROWSER_AI_DATA_DIR: directory, BROWSER_AI_PROCEDURES_DIR: '' };
  const control = action => JSON.parse(execFileSync(process.execPath,
    [require.resolve('../src/yoncode-resident'), action], { env, timeout: 5000, windowsHide: true }));
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(c => c.close()));
    if (control('--stop-idle').draining) rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  async function client(args = ['execution', '--yoncode'], config = {}) {
    const c = new Client({ name: 'test', version: '1' });
    clients.push(c);
    // In mixed mode a Node reviewer starts the host before native clients join.
    const native = mode === 'native' || (mode === 'mixed' && args[0] !== 'review');
    const prefix = native ? [process.execPath, require.resolve('../src/stdio-setup')] : [require.resolve('../src/mcp')];
    await c.connect(new StdioClientTransport({ command: native ? binary : process.execPath,
      args: [...prefix, '--tools', ...args], env: { ...env, ...config } }));
    return c;
  }
  const reviewer = await client(['review']);
  const [a,b,dsh] = await Promise.all([client(), client(['execution']), client(['execution', '--dsh'])]);
  const first = control('--status');
  assert.equal(first.sessions, 4);
  assert.throws(() => control('--stop-idle'),
    error => error.status === 2 && JSON.parse(error.stdout).draining === false);
  // More than one pipe buffer in each direction; no framing by the forwarder.
  await a.request({ method: 'ping', params: { _meta: { payload: '测试'.repeat(32768) } } },
    require('zod').z.object({}), { timeout: 5000 });
  const tools = async c => (await c.listTools()).tools.map(t => t.name);
  const review = await tools(reviewer);
  assert.ok(review.includes('eval_pending') && !review.includes('browser_run'));
  for (const c of [a,b,dsh]) {
    const names = await tools(c);
    assert.ok(names.includes('browser_run') && !names.includes('eval_pending'));
    assert.equal(names.includes('asp_ui_template_update_field'), c === b);
    const call = async (name, args) => (await c.callTool({ name, arguments: args })).structuredContent.data;
    const flagship = await call('run_begin', { goal: '只查工作台入口', url: 'https://global.yonyoucloud.com/' });
    const query = await call('run_begin', { goal: '查询一个有银行信息的客户', url: 'https://global.yonyoucloud.com/' });
    assert.equal(query.editionRoute.action, 'flagship_openapi');
    assert.equal(query.editionRoute.example.args.bankInfo, true);
    assert.equal(query.editionRoute.example.args.limit, 1);
    assert.ok(query.timings.totalMs >= query.timings.routeMs);
    const advanced = await call('run_begin', { goal: '只查接口目录', url: 'https://erp.example.test/nccloud/' });
    const declared = await call('product_tools', { runId: flagship.runId, action: 'workbench' });
    assert.ok(declared.operations.some(op => op.operation === 'asp_workbench_query_templates'));
    assert.deepEqual((await call('product_tools', { runId: advanced.runId, action: 'workbench' })).operations, []);
    assert.ok(advanced.editionRoute.productToolActions.includes('ncc_openapi'));
  }
  await reviewer.close();
  const begin = c => c.callTool({ name: 'run_begin', arguments: {
    requestId: 'one', url: 'https://example.test', goal: 'lookup', criteria: []
  } }).then(r => r.structuredContent.data.runId);
  const id = await begin(a);
  assert.ok(id);
  const catalog = async c => (await c.callTool({ name: 'product_tools',
    arguments: { runId: id, action: 'workflow' } })).isError;
  assert.equal(await catalog(dsh), true);
  assert.notEqual(await catalog(b), true);
  await dsh.close();
  await a.close();
  assert.equal(await begin(b), id);
  assert.ok((await b.listTools()).tools.some(tool => tool.name === 'browser_run'));
  await b.close();
  const next = await client();
  assert.equal(await begin(next), id);
  const later = control('--status');
  assert.equal(later.pid, first.pid);
  assert.equal(later.connections, 5);
  assert.deepEqual(later.byRole, { review: 1, execution: 1, dsh: 1, yoncode: 2 });
  assert.equal(later.sessions, 1);
});

test('overlapping calls cannot inherit a different launcher binding or review host', async () => {
  const { clientEnv, withClient, reviewHost } = require('../src/client-context');
  const check = (yoncode, marker) => withClient({ yoncode, env: { BROWSER_AI_CONFIG_PROFILE: marker } }, async () => {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(clientEnv().BROWSER_AI_CONFIG_PROFILE, marker);
    assert.equal(reviewHost(), yoncode ? 'yoncode' : 'standalone');
  });
  await Promise.all([check(true, 'profile-a'), check(false, 'profile-b'), check(false, undefined)]);
  assert.equal(clientEnv(), process.env);
});

test('only a materialized current readback is handed to review on YonCode disconnect', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-query-session-'));
  const host = createService({ dataDir: dir, yoncodeCleanup: true, startCleanupWorker: () => process.pid,
    egoAdapter: { run: execution => new Promise(resolve => setImmediate(() => resolve({
      state: 'succeeded', executionStopped: true, spaceId: 31,
      result: execution.mdfLookup ? { ok: true, code: '007', mdf: {
        available: true, template: 'T', statusText: 'Draft', billNo: 'doc',
        fields: { code: { display: '007', value: '007' }, vouchdate: { display: '2026-12-16' },
          unit: { display: 'EUR', value: 'internal' } },
        labelMatches: { Unit: { key: 'unit', status: 'matched', visibleCount: 1, hiddenCount: 0 },
          Branch: { status: 'hidden', visibleCount: 0, hiddenCount: 1 } }
      } } : { ok: true }
    }))) } });
  t.after(() => { host.close(); rmSync(dir, { recursive: true, force: true }); });
  for (const mode of ['direct', 'status', 'full', 'summary', 'write', 'criteria', 'later', 'explicit', 'orphan']) {
    const client = createService({ sharedHost: host, yoncodeCleanup: true });
    const criteria = mode === 'criteria' ? [{ id: 'approval', path: 'status', equals: 'approved' }] : [];
    const { runId } = client.begin({ requestId: mode, url: 'https://example.test', goal: 'lookup', criteria });
    const extra = purpose => client.browserRun({ runId, requestId: purpose, purpose, code: 'return 1' });
    await extra(mode === 'write' ? 'execute' : 'observe');
    const defer = ['status', 'full', 'summary'].includes(mode);
    const args = { runId, requestId: 'query', purpose: 'execute', code: 'return 2', mdfLookup: true,
      args: { billCode: '007', headerLabels: ['Unit', 'Branch'] } };
    let response = await client.browserRun(args, { waitMs: defer ? 0 : 2000 });
    const { executionId } = response;
    if (defer) {
      assert.equal(response.queryReceipt, undefined);
      await host.pending.get(executionId);
      response = await client.get({ runId, executionId, view: mode === 'full' ? undefined : mode });
    }
    const eligible = !['write', 'criteria', 'summary'].includes(mode);
    assert.equal(!!response.queryReceipt, eligible, mode);
    if (eligible) {
      assert.equal(response.queryReceipt.state, 'answered_with_gaps');
      assert.equal(response.queryReceipt.fields[0].display, 'EUR');
      assert.equal(JSON.stringify(response.queryReceipt).includes('internal'), false);
      assert.deepEqual(response.queryReceipt.missing, ['Branch']);
      await assert.rejects(client.finish({ runId, requestId: 'not-an-approval', outcome: 'succeeded' }),
        { code: 'VERIFICATION_REQUIRED' });
    }
    if (mode === 'later') await extra('execute');
    if (mode === 'explicit') await client.finish({ runId, requestId: 'explicit', outcome: 'unknown' });
    if (mode === 'orphan') {
      await host.recoverOrphans();
      const live = host.run(runId);
      assert.equal(live.state, 'active');
      live.returnedQuery.hostPid = 2147483647;
      host.store.put('run', runId, live);
      await host.recoverOrphans();
      assert.equal(host.run(runId).state, 'lookup_returned');
      assert.equal(host.run(runId).cleanup.state, 'deferred');
      await host.recoverOrphans();
    }
    client.close();
    const saved = host.run(runId);
    assert.equal(saved.state === 'lookup_returned', ['direct', 'status', 'full', 'orphan'].includes(mode), mode);
    assert.equal(saved.returnedQuery, undefined);
    if (mode === 'explicit') assert.equal(saved.feedback.requestId, 'explicit');
    if (saved.state === 'lookup_returned') {
      assert.equal(saved.feedback.outcome, 'unknown');
      assert.equal(saved.feedback.query.executionId, executionId);
      assert.equal(host.reviewState(saved), 'pending');
      assert.ok(saved.cleanup.disconnectedAt);
    }
  }
  assert.equal((await host.pendingReviews(0, 20)).runs.length, 5);
});

test('disconnect retains pending round, parks only its own space and never replays', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-resident-session-'));
  let finish, calls = 0;
  const scheduled = [];
  const host = createService({ dataDir: dir, yoncodeCleanup: true,
    startCleanupWorker: (_, id) => { scheduled.push(id); return process.pid; },
    egoAdapter: { run: () => { calls++; return new Promise(resolve => { finish = resolve; }); } } });
  t.after(() => { host.close(); rmSync(dir, { recursive: true, force: true }); });
  const session = () => createService({ sharedHost: host, yoncodeCleanup: true, waitMs: 0 });
  const a = session(), b = session();
  const begin = (c, requestId) => c.begin({ requestId, url: 'https://example.test', goal: 'lookup', criteria: [] });
  const { runId } = begin(a, 'one');
  const other = begin(b, 'two');
  const args = { runId, requestId: 'round', purpose: 'execute', code: 'return 1' };
  const first = await a.browserRun(args);
  const pending = host.pending.get(first.executionId);
  a.close();
  assert.equal((await b.browserRun(args)).executionId, first.executionId);
  assert.equal(calls, 1);
  finish({ state: 'succeeded', executionStopped: true, spaceId: 17, result: 1 });
  await pending;
  assert.equal(b.executions(runId)[0].state, 'succeeded');
  assert.deepEqual(scheduled, [runId]);
  assert.ok(b.run(runId).cleanup.disconnectedAt);
  assert.equal(b.run(other.runId).cleanup.state, 'not_requested');
  b.close();
});

test('registered native stdio handoff rejects a failed readback and verifies a later matching receipt', {
  skip: process.platform !== 'win32' || (!process.env.BROWSER_AI_TEST_STDIO && !existsSync(binary)),
  timeout: 30000
}, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'browser-acceptance-native-'));
  const env = { ...process.env, BROWSER_AI_DATA_DIR: directory, BROWSER_AI_PROCEDURES_DIR: '' };
  const client = new Client({ name: 'acceptance-fixture', version: '1' });
  const control = action => JSON.parse(execFileSync(process.execPath,
    [require.resolve('../src/yoncode-resident'), action], { env, timeout: 5000, windowsHide: true }));
  let connected = false;
  t.after(async () => {
    if (connected) {
      await client.close();
      if (control('--stop-idle').draining) rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
    } else rmSync(directory, { recursive: true, force: true });
  });

  // Seed only the independent, local test DB. No Ego page is opened or accessed.
  const fixture = createService({ dataDir: directory, waitMs: 1000, egoAdapter: {
    async run(execution) { return { state: 'succeeded', executionStopped: true, result: execution.args }; }
  } });
  const record = { id: 'toy-1', saved: true };
  const { runId } = fixture.begin({ requestId: 'native-fixture', url: 'https://example.test', goal: 'Verify record',
    criteria: [{ id: 'verified-save', path: 'record', equals: record }] });
  try {
    await fixture.browserRun({ runId, requestId: 'toy-write', purpose: 'execute', code: 'return input;', args: { banner: 'saved' } });
    const denied = await fixture.browserRun({ runId, requestId: 'toy-denied', purpose: 'observe',
      code: 'return input;', args: { ok: false, error: 'readback_failed', record } });
    assert.equal(denied.observationId, undefined);
    // Legacy persisted records still cannot certify the readback.
    fixture.store.put('observation', 'legacy-failure', { observationId: 'legacy-failure', runId,
      sequence: denied.sequence, executionId: denied.executionId, observedAt: 10, value: denied.result });
    const recovered = await fixture.browserRun({ runId, requestId: 'toy-recovered', purpose: 'observe',
      code: 'return input;', args: { ok: true, record } });
    assert.ok(recovered.observationId);
    await client.connect(new StdioClientTransport({ command: binary,
      args: [process.execPath, require.resolve('../src/stdio-setup'), '--tools', 'execution', '--yoncode'], env }));
    connected = true;
    const finish = (requestId, observationId) => client.callTool({ name: 'run_finish', arguments: {
      runId, requestId, outcome: 'succeeded', verification: [{ criterionId: 'verified-save', observationId }]
    } });
    const rejected = await finish('native-bad', 'legacy-failure');
    assert.equal(rejected.isError, true);
    assert.equal(rejected.structuredContent.data.code, 'VERIFICATION_REQUIRED');
    const accepted = await finish('native-good', recovered.observationId);
    assert.notEqual(accepted.isError, true, JSON.stringify(accepted));
    assert.equal(accepted.structuredContent.data.outcome, 'succeeded');
    assert.equal(accepted.structuredContent.data.state, 'completed');
  } finally { fixture.close(); }
});
