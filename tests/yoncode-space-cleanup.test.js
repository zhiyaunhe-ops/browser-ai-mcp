'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createService } = require('../src/service');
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
    scheduled, closedSpaces, advance: ms => { now += ms; }, now: () => now,
    open(yoncodeCleanup = true) {
      const service = createService({
        dataDir, yoncodeCleanup, clock: () => now, waitMs: 100,
        startCleanupWorker: (_, runId) => scheduled.push(runId),
        egoAdapter: {
          run: async () => ({ state: 'succeeded', spaceId: 41, result: { ready: true }, executionStopped: true }),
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

test('YonCode starts a five-minute deadline at session end and cleans once across processes', async t => {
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
  assert.equal(firstWorker.run(request.runId).cleanup.dueAt, f.now() + CLEANUP_GRACE_MS);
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
  assert.equal(worker.run(runId).cleanup.dueAt, f.now() + CLEANUP_GRACE_MS);
  f.advance(CLEANUP_GRACE_MS);
  await worker.flushDeferredCleanup(runId);
  const run = worker.run(runId);
  assert.equal(run.state, 'needs_verification');
  assert.equal(run.cleanup.state, 'succeeded');
  assert.equal(run.feedback, undefined);
});
