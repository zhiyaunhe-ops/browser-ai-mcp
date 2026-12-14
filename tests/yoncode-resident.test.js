'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createService } = require('../src/service');

test('independent stdio clients share the host but not protocol state', {
  skip: process.platform !== 'win32', timeout: 30000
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
    await c.connect(new StdioClientTransport({ command: process.execPath,
      args: [require.resolve('../src/mcp'), '--tools', ...args], env: { ...env, ...config } }));
    return c;
  }
  const reviewer = await client(['review']);
  const [a,b,dsh] = await Promise.all([client(), client(['execution']), client(['execution', '--dsh'])]);
  const first = control('--status');
  assert.equal(first.sessions, 4);
  const tools = async c => (await c.listTools()).tools.map(t => t.name);
  const review = await tools(reviewer);
  assert.ok(review.includes('eval_pending') && !review.includes('browser_run'));
  for (const c of [a,b,dsh]) {
    const names = await tools(c);
    assert.ok(names.includes('browser_run') && !names.includes('eval_pending'));
    assert.equal(names.includes('asp_ui_template_update_field'), c === b);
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
