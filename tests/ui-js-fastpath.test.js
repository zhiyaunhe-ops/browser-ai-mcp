'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BrowserService } = require('../src/service');
const { ScriptCache } = require('../src/script-cache');

function fixture(t, run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-ai-fastpath-'));
  const proceduresDir = path.join(dataDir, 'procedures');
  fs.mkdirSync(proceduresDir);
  const service = new BrowserService({
    dataDir, waitMs: 0, egoAdapter: { run }, scriptCache: new ScriptCache({ proceduresDir })
  });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const { runId } = service.begin({
    requestId: 'begin-fastpath', goal: 'read synthetic value', url: 'https://example.test/', criteria: []
  });
  return { service, args: { runId, requestId: 'round-1', purpose: 'observe', code: 'return { value: 7 };' } };
}

test('short wait returns the terminal result and independent observation inline', async t => {
  let calls = 0;
  const { service, args } = fixture(t, async () => {
    calls++;
    return { state: 'succeeded', executionStopped: true, result: { value: 7 } };
  });
  const result = await service.browserRun(args, { waitMs: 1000 });
  assert.equal(result.state, 'succeeded');
  assert.deepEqual(result.result, { value: 7 });
  assert.ok(result.observationId);
  assert.equal(calls, 1);
});

test('wait expiry and retry with a different wait budget preserve execution identity', async t => {
  let calls = 0;
  let finish;
  const deferred = new Promise(resolve => { finish = resolve; });
  const { service, args } = fixture(t, () => { calls++; return deferred; });
  const first = await service.browserRun(args, { waitMs: 1 });
  assert.equal(first.state, 'running');
  assert.equal(calls, 1);
  const next = service.browserRun(args, { waitMs: 1000 });
  finish({ state: 'succeeded', executionStopped: true, result: { value: 7 } });
  const done = await next;
  assert.equal(done.executionId, first.executionId);
  assert.equal(done.state, 'succeeded');
  const replay = await service.browserRun(args, { waitMs: 0 });
  assert.equal(replay.executionId, first.executionId);
  assert.equal(calls, 1);
});

test('wait option does not abort underlying work on timeout', async () => {
  let release;
  let finished = false;
  const pending = new Promise(resolve => { release = resolve; }).then(() => { finished = true; });
  const context = { waitMs: 0 };
  await BrowserService.prototype.wait.call(context, pending, 1);
  assert.equal(finished, false);
  release();
  await BrowserService.prototype.wait.call(context, pending, 1000);
  assert.equal(finished, true);
});
