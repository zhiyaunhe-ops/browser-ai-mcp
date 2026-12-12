'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createService } = require('../src/service');
const { EgoAdapter } = require('../src/ego');

function fixture(t, adapter) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recover-mcp-'));
  const service = createService({ dataDir, egoAdapter: adapter });
  t.after(() => { service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return service;
}

test('restart materializes original observations exactly once and never launches work', async t => {
  const service = fixture(t, new EgoAdapter());
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
  const seed = (id, ownerPid, receiptRun = id) => {
    const directory = path.join(service.store.directory, id);
    fs.mkdirSync(directory);
    const round = { executionId: id, runId: id, sequence: 1, state: 'running', purpose: 'observe', ownerPid, directory };
    service.store.put('run', id, { runId: id, sequence: 1, state: 'active', cleanup: { state: 'pending' } });
    service.store.put('execution', id, round);
    fs.writeFileSync(path.join(directory, 'exit.json'), JSON.stringify({ executionId: id, code: 0 }));
    fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify({ executionId: id, runId: receiptRun,
      state: 'succeeded', executionStopped: true, result: { value: 42 } }));
  };
  seed('orphan', deadPid);
  seed('foreign', deadPid, 'another');
  seed('active', process.pid);
  seed('uncertain', deadPid);
  fs.unlinkSync(path.join(service.store.directory, 'uncertain', 'exit.json'));
  fs.writeFileSync(path.join(service.store.directory, 'uncertain', 'process.json'),
    JSON.stringify({ executionId: 'uncertain', pid: process.pid }));
  await Promise.all([service.recoverOrphans(), service.recoverOrphans()]);
  const result = service.executions('orphan')[0];
  assert.equal(result.state, 'succeeded');
  assert.deepEqual(service.store.get('observation', result.observationId).value, { value: 42 });
  assert.equal(service.run('orphan').cleanup.state, 'pending');
  assert.equal(service.executions('foreign')[0].state, 'outcome_unknown');
  assert.equal(service.executions('active')[0].state, 'running');
  assert.equal(service.executions('uncertain')[0].state, 'running');
  assert.equal(service.store.db.prepare("SELECT count(*) AS n FROM entities WHERE kind='observation'").get().n, 1);
});

test('late result after timeout reaches the original round without polling or replay', async t => {
  let onClose, calls = 0;
  const service = fixture(t, { async run(options, callback) {
    onClose = callback;
    calls++;
    return { state: 'outcome_unknown', executionStopped: false, error: { code: 'EGO_TIMEOUT' } };
  } });
  const { runId } = service.begin({ requestId: 'start', goal: 'Read value', url: 'https://example.org/', criteria: [] });
  const request = { runId, requestId: 'read', purpose: 'observe', code: 'return 42;' };
  const first = await service.browserRun(request);
  assert.equal(first.state, 'outcome_unknown');
  onClose({ state: 'succeeded', executionStopped: true, result: 42 });
  const saved = service.executions(runId)[0];
  assert.equal(saved.state, 'succeeded');
  assert.equal(service.run(runId).state, 'active');
  assert.equal(service.run(runId).outcome, undefined);
  assert.equal((await service.browserRun(request)).observationId, saved.observationId);
  assert.equal(calls, 1);
});
