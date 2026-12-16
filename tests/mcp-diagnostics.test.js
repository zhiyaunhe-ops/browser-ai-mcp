'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer } = require('../src/mcp');
const { createService } = require('../src/service');
const { ScriptCache } = require('../src/script-cache');

const suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-ai-diagnostics-'));
// Do not consult a developer's real review databases or installed procedures.
process.env.TELEGRAM_REVIEW_DB = path.join(suiteRoot, 'telegram.sqlite');
process.env.REVIEW_DB = path.join(suiteRoot, 'review.sqlite');
test.after(() => fs.rmSync(suiteRoot, { recursive: true, force: true }));

async function fixture(t, { controlled = false } = {}) {
  const directory = fs.mkdtempSync(path.join(suiteRoot, 'case-'));
  const proceduresDir = path.join(directory, 'procedures');
  fs.mkdirSync(proceduresDir);
  const calls = [];
  const pending = new Map();
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const adapter = {
    async run(options) {
      calls.push(options);
      if (controlled) return new Promise(resolve => pending.set(options.executionId, resolve));
      // Only these test-authored source fixtures execute here; no real browser.
      const result = await new AsyncFunction('input', options.code)(options.args);
      return { state: 'succeeded', executionStopped: true, result };
    },
    async recover() { return null; },
    async finish() { return { state: 'succeeded', executionStopped: true }; }
  };
  let now = 1700000000000;
  const service = createService({ dataDir: path.join(directory, 'data'), egoAdapter: adapter,
    waitMs: 0, clock: () => ++now, scriptCache: new ScriptCache({ proceduresDir }),
    yoncodeCleanup: true, startCleanupWorker: () => null });
  const server = createMcpServer(service);
  const client = new Client({ name: 'diagnostics-regression', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => {
    for (const resolve of pending.values()) resolve({ state: 'failed', executionStopped: true,
      error: { code: 'FIXTURE_TEARDOWN', message: 'Fixture closed before explicit completion' } });
    await new Promise(resolve => setImmediate(resolve));
    await client.close();
    await server.close();
    service.close();
  });
  const call = (name, args) => client.callTool({ name, arguments: args });
  const data = async (name, args) => {
    const response = await call(name, args);
    assert.notEqual(response.isError, true, JSON.stringify(response));
    assert.ok(response.structuredContent?.data, 'MCP returns its documented structured data');
    return response.structuredContent.data;
  };
  const begin = requestId => data('run_begin', { requestId, goal: 'Inspect diagnostic fixture',
    url: 'https://fixture.example.test/diagnostics', criteria: [] });
  const settle = async (executionId, result) => {
    assert.ok(pending.has(executionId), 'the fixture must have a real pending adapter invocation');
    pending.get(executionId)(result);
    pending.delete(executionId);
    await new Promise(resolve => setImmediate(resolve));
  };
  return { directory, calls, client, call, data, begin, settle };
}

test('run_get waits only for the selected original round, without a second dispatch', async t => {
  const env = await fixture(t, { controlled: true });
  const { runId } = await env.begin('waiting');
  const { executionId } = await env.data('browser_run', { runId, requestId: 'read', purpose: 'observe',
    code: 'return 17', waitMs: 0 });
  const args = { runId, executionId, waitMs: 1000, view: 'status' };
  assert.equal((await env.call('run_get', { ...args, runId: 'other' })).isError, true);
  const read = env.data('run_get', args);
  await new Promise(resolve => setImmediate(resolve));
  await env.settle(executionId, { state: 'succeeded', executionStopped: true, result: 17 });
  assert.equal((await read).executions[0].result, 17);
  assert.equal(env.calls.length, 1);
});

async function terminal(env, runId, executionId) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const status = await env.data('run_get', { runId, executionId, view: 'status' });
    const execution = status.executions[0];
    if (!['queued', 'running'].includes(execution.state)) return execution;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('fixture execution did not complete');
}

function propertySchema(schema, name) {
  const property = schema.properties[name];
  if (!property.$ref) return property;
  assert.ok(property.$ref.startsWith('#/'), 'tool schemas use local references');
  const target = property.$ref.slice(2).split('/').reduce((value, key) =>
    value[key.replace(/~1/g, '/').replace(/~0/g, '~')], schema);
  return { ...target, ...property };
}

test('MCP tools/list advertises codeFile and conditional summary arguments', async t => {
  const env = await fixture(t);
  const tools = (await env.client.listTools()).tools;
  const browserRun = tools.find(tool => tool.name === 'browser_run');
  const runGet = tools.find(tool => tool.name === 'run_get');
  const fileSchema = propertySchema(browserRun.inputSchema, 'codeFile');
  assert.equal(fileSchema.type, 'string');
  assert.match(fileSchema.description, /absolute/i);
  assert.match(fileSchema.description, /UTF-8/);
  assert.ok(!browserRun.inputSchema.required.includes('codeFile'));
  assert.ok(runGet.inputSchema.properties.view.enum.includes('summary'));
  assert.ok(runGet.inputSchema.properties.view.enum.includes('status'));
  const tokenSchema = propertySchema(runGet.inputSchema, 'ifChangedSince');
  assert.equal(tokenSchema.type, 'string');
  assert.match(tokenSchema.description, /summary/);
});

test('codeFile executes exact UTF-8 source, preserves the file and deduplicates by request and bytes', async t => {
  const env = await fixture(t);
  const { runId } = await env.begin('file-begin');
  const codeFile = path.join(env.directory, 'fixture source.js');
  const source = 'return { revision: 1, greeting: "你好" };\r\n';
  const original = Buffer.from(source, 'utf8');
  fs.writeFileSync(codeFile, original);
  const before = fs.statSync(codeFile);
  const request = { runId, requestId: 'file-round', purpose: 'observe', codeFile };
  const first = await env.data('browser_run', request);
  assert.deepEqual((await terminal(env, runId, first.executionId)).result, { revision: 1, greeting: '你好' });
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].code, source);
  assert.deepEqual(first.codeSource, { kind: 'file', path: codeFile,
    sha256: crypto.createHash('sha256').update(original).digest('hex') });
  assert.deepEqual(fs.readFileSync(codeFile), original);
  assert.equal(fs.statSync(codeFile).mtimeMs, before.mtimeMs);

  const repeated = await env.data('browser_run', request);
  assert.equal(repeated.executionId, first.executionId);
  assert.equal(env.calls.length, 1, 'a retry must not dispatch another adapter execution');
  assert.deepEqual(fs.readFileSync(codeFile), original);
  assert.equal(fs.statSync(codeFile).mtimeMs, before.mtimeMs);

  // A UTF-8 BOM changes source bytes while decoding to the same program. The
  // source digest must participate in deduplication, not just decoded text.
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), original]);
  fs.writeFileSync(codeFile, withBom);
  const byteConflict = await env.call('browser_run', request);
  assert.equal(byteConflict.isError, true);
  assert.equal(byteConflict.structuredContent.data.code, 'REQUEST_CONFLICT');
  assert.equal(env.calls.length, 1);
  assert.deepEqual(fs.readFileSync(codeFile), withBom);

  const changed = Buffer.from('return { revision: 2, greeting: "changed" };\n');
  fs.writeFileSync(codeFile, changed);
  const conflict = await env.call('browser_run', request);
  assert.equal(conflict.isError, true);
  assert.equal(conflict.structuredContent.data.code, 'REQUEST_CONFLICT');
  assert.equal(env.calls.length, 1);
  const next = await env.data('browser_run', { ...request, requestId: 'file-round-new' });
  assert.notEqual(next.executionId, first.executionId);
  assert.deepEqual((await terminal(env, runId, next.executionId)).result, { revision: 2, greeting: 'changed' });
  assert.equal(env.calls.length, 2, 'a new request ID intentionally starts a new execution');
  assert.equal(next.codeSource.sha256, crypto.createHash('sha256').update(changed).digest('hex'));
  assert.deepEqual(fs.readFileSync(codeFile), changed);
});

test('invalid or conflicting codeFile sources return actionable errors without browser dispatch', async t => {
  const env = await fixture(t);
  const { runId } = await env.begin('invalid-file-begin');
  const write = (name, bytes) => {
    const file = path.join(env.directory, name);
    fs.writeFileSync(file, bytes);
    return file;
  };
  const valid = write('valid.js', 'return 1;');
  const cases = [
    ['missing', { codeFile: path.join(env.directory, 'missing.js') }],
    ['relative', { codeFile: 'relative.js' }],
    ['non-utf8', { codeFile: write('invalid-utf8.js', Buffer.from([0xc3, 0x28])) }],
    ['empty', { codeFile: write('empty.js', '') }],
    ['whitespace', { codeFile: write('whitespace.js', ' \r\n\t') }],
    ['directory', { codeFile: env.directory }],
    ['oversize', { codeFile: write('oversize.js', Buffer.alloc(1024 * 1024 + 1, 32)) }],
    ['inline-conflict', { codeFile: valid, code: 'return 2;' }],
    ['script-conflict', { codeFile: valid, script: { id: 'fixture', version: '1' } }]
  ];
  for (const [label, fields] of cases) {
    const response = await env.call('browser_run', { runId, requestId: label, purpose: 'observe', ...fields });
    assert.equal(response.isError, true, label);
    const error = response.structuredContent.data;
    assert.equal(error.code, 'INVALID_ARGUMENT', label);
    assert.equal(error.executionStarted, false, label);
    assert.ok(error.issues.some(issue => issue.code === 'BROWSER_CODE_SOURCE' && issue.field === 'codeFile'), label);
    assert.equal(env.calls.length, 0, label);
  }
  const status = await env.data('run_get', { runId, view: 'status' });
  assert.equal(status.executionCount, 0);
  assert.deepEqual(status.executions, []);
  assert.equal(fs.readFileSync(valid, 'utf8'), 'return 1;');
});

test('summary changes across execution states, retains diagnostics and never replays a round', async t => {
  const env = await fixture(t, { controlled: true });
  const { runId } = await env.begin('summary-begin');
  const empty = await env.data('run_get', { runId, view: 'summary' });
  assert.equal(empty.executionCount, 0);
  const started = await env.data('browser_run', { runId, requestId: 'first', purpose: 'observe',
    code: 'function readLater() { return document.title; } return input;' });
  const running = await env.data('run_get', { runId, view: 'summary', ifChangedSince: empty.changeToken });
  assert.notEqual(running.changeToken, empty.changeToken);
  assert.equal(running.notModified, undefined);
  assert.equal(running.executions[0].state, 'running');
  assert.deepEqual(running.executionStates, { running: 1 });
  assert.ok(running.executions[0].programWarnings.some(warning => warning.code === 'EGO_CONTEXT_UNCERTAIN'));
  assert.equal(Object.hasOwn(running.executions[0], 'result'), false);
  assert.deepEqual(running.executions[0].details, { tool: 'run_get',
    arguments: { runId, executionId: started.executionId, view: 'status' } });

  const unchanged = await env.data('run_get', { runId, view: 'summary', ifChangedSince: running.changeToken });
  assert.deepEqual(unchanged, { runId, view: 'summary', notModified: true, changeToken: running.changeToken });
  assert.equal(env.calls.length, 1);

  const fullResult = { marker: 'FULL_RESULT_ONLY', text: 'body'.repeat(1000), count: 17 };
  await env.settle(started.executionId, { state: 'succeeded', executionStopped: true, result: fullResult });
  const succeeded = await env.data('run_get', { runId, view: 'summary', ifChangedSince: running.changeToken });
  assert.notEqual(succeeded.changeToken, running.changeToken);
  assert.equal(succeeded.notModified, undefined);
  assert.deepEqual(succeeded.executionStates, { succeeded: 1 });
  assert.equal(succeeded.executions[0].state, 'succeeded');
  assert.equal(succeeded.executions[0].executionStopped, true);
  assert.ok(succeeded.executions[0].observationId);
  assert.equal(succeeded.executions[0].resultAvailable, true);
  assert.equal(succeeded.executions[0].error, null);
  assert.deepEqual(succeeded.executions[0].programWarnings, running.executions[0].programWarnings);
  assert.equal(JSON.stringify(succeeded).includes('FULL_RESULT_ONLY'), false);
  const details = succeeded.executions[0].details;
  const status = await env.data(details.tool, details.arguments);
  assert.deepEqual(status.executions[0].result, fullResult, 'status preserves the previous result-body contract');
  assert.equal(status.executions[0].observationId, succeeded.executions[0].observationId);
  assert.equal(env.calls.length, 1);

  const second = await env.data('browser_run', { runId, requestId: 'second', purpose: 'observe', code: 'return input;' });
  const secondRunning = await env.data('run_get', { runId, view: 'summary', ifChangedSince: succeeded.changeToken });
  assert.notEqual(secondRunning.changeToken, succeeded.changeToken);
  assert.deepEqual(secondRunning.executionStates, { succeeded: 1, running: 1 });
  const failure = { code: 'EGO_EXECUTION_FAILED', message: 'Fixture operation failed', mayHaveLateEffects: false };
  await env.settle(second.executionId, { state: 'failed', executionStopped: true, error: failure });
  const failed = await env.data('run_get', { runId, view: 'summary', ifChangedSince: secondRunning.changeToken });
  assert.notEqual(failed.changeToken, secondRunning.changeToken);
  assert.equal(failed.executions[0].state, 'failed');
  assert.deepEqual(failed.executions[0].error, failure);
  assert.equal(failed.executions[0].resultAvailable, false);
  assert.notEqual(failed.outcome, 'succeeded', 'query success must not be presented as business success');
  assert.deepEqual(failed.executionStates, { succeeded: 1, failed: 1 });
  const sameFailure = await env.data('run_get', { runId, view: 'summary', ifChangedSince: failed.changeToken });
  assert.equal(sameFailure.notModified, true);
  assert.equal(env.calls.length, 2);

  const third = await env.data('browser_run', { runId, requestId: 'third', purpose: 'observe', code: 'return input;' });
  await env.settle(third.executionId, { state: 'succeeded', executionStopped: true, result: { next: true } });
  const latest = await env.data('run_get', { runId, view: 'summary', ifChangedSince: failed.changeToken });
  assert.notEqual(latest.changeToken, failed.changeToken);
  assert.equal(latest.executionCount, 3);
  assert.equal(latest.returnedExecutionCount, 1);
  assert.equal(latest.executions.length, 1);
  assert.equal(latest.executions[0].executionId, third.executionId);
  assert.equal(latest.hasMoreExecutions, true);
  assert.deepEqual(latest.executionStates, { succeeded: 2, failed: 1 }, 'a hidden failed round remains visible in state counts');
  assert.notEqual(latest.outcome, 'succeeded');
  const all = await env.data('run_get', { runId, view: 'summary', limit: 3, ifChangedSince: latest.changeToken });
  assert.equal(all.notModified, undefined, 'changing the requested summary window invalidates its token');
  assert.equal(all.returnedExecutionCount, 3);
  assert.equal(all.hasMoreExecutions, false);
  assert.deepEqual(all.executions.find(item => item.executionId === second.executionId).error, failure);
  assert.ok(all.executions.every(item => !Object.hasOwn(item, 'result')));
  assert.equal(env.calls.length, 3);
});

test('conditional summary tokens are scoped to the selected run and execution', async t => {
  const env = await fixture(t);
  const first = await env.begin('scope-first');
  const other = await env.begin('scope-other');
  const firstSummary = await env.data('run_get', { runId: first.runId, view: 'summary' });
  const otherSummary = await env.data('run_get', { runId: other.runId, view: 'summary', ifChangedSince: firstSummary.changeToken });
  assert.equal(otherSummary.notModified, undefined);
  assert.notEqual(otherSummary.changeToken, firstSummary.changeToken);
  const observed = await env.data('browser_run', { runId: first.runId, requestId: 'observe', purpose: 'observe', code: 'return { ok: true };' });
  await terminal(env, first.runId, observed.executionId);
  const foreign = await env.call('run_get', { runId: other.runId, executionId: observed.executionId,
    view: 'summary', ifChangedSince: otherSummary.changeToken });
  assert.equal(foreign.isError, true);
  assert.equal(foreign.structuredContent.data.code, 'EXECUTION_NOT_FOUND');
  const selected = await env.data('run_get', { runId: first.runId, executionId: observed.executionId, view: 'summary' });
  const repeated = await env.data('run_get', { runId: first.runId, executionId: observed.executionId,
    view: 'summary', ifChangedSince: selected.changeToken });
  assert.equal(repeated.notModified, true);
  assert.equal(env.calls.length, 1);
});

test('summary rejects evidence cursors and conditional tokens on other views', async t => {
  const env = await fixture(t);
  const { runId } = await env.begin('invalid-summary-begin');
  for (const fields of [
    { view: 'summary', cursor: 0 },
    { view: 'summary', cursor: 1 },
    { view: 'status', ifChangedSince: 'token' },
    { ifChangedSince: 'token' }
  ]) {
    const response = await env.call('run_get', { runId, ...fields });
    assert.equal(response.isError, true, JSON.stringify(fields));
    assert.equal(response.structuredContent.data.code, 'INVALID_ARGUMENT');
    assert.equal(response.structuredContent.data.notModified, undefined);
  }
  const status = await env.data('run_get', { runId, view: 'status', cursor: 0 });
  assert.ok(Array.isArray(status.evidence.refs), 'the existing status cursor stays supported');
  assert.equal(env.calls.length, 0);
});
