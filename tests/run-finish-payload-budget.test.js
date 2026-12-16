'use strict';

// Guards the run_finish response budget: the default acknowledgement is
// serialized twice (content text + structuredContent) in one JSON-RPC line, so
// returning the full run doubles a multi-kilobyte payload. The complete run
// must stay reachable through run_get.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer } = require('../src/mcp');
const { createService } = require('../src/service');

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'browser-ai-finish-budget-'));
}

async function withMcp(t, service) {
  const server = createMcpServer(service, 'execution');
  const client = new Client({ name: 'finish-budget-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => {
    await client.close();
    await server.close();
    service.close();
  });
  return client;
}

// Reconstruct the literal JSON-RPC line the transport writes for a tool result.
function rawLineBytes(result, id = 2) {
  return Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n', 'utf8');
}

// Reconstruct the literal JSON-RPC line for raw service data (direct finish
// calls bypass the MCP tool-result wrapper).
function dataLineBytes(data, id = 2) {
  const structuredContent = { data };
  return rawLineBytes({ structuredContent,
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }] }, id);
}

async function waitForExecution(client, runId, executionId) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const data = (await client.callTool({ name: 'run_get', arguments: { runId, view: 'summary' } })).structuredContent.data;
    const execution = data.executions.find(item => item.executionId === executionId);
    if (execution && !['queued', 'running'].includes(execution.state)) return execution;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(`execution ${executionId} did not settle`);
}

test('run_finish stays inside the MCP line budget for first call and replay', async t => {
  let finishCalls = 0;
  const adapter = {
    async run(options) {
      const marker = options.code.match(/marker:\s*"([^"]+)"/)?.[1] ?? null;
      return { state: 'succeeded', result: marker === null ? null : { marker }, spaceId: 41, executionStopped: true };
    },
    async finish() { finishCalls++; return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };
  const service = createService({ dataDir: temporaryDirectory(), egoAdapter: adapter, waitMs: 5 });
  const client = await withMcp(t, service);
  const begin = (await client.callTool({ name: 'run_begin', arguments: {
    requestId: 'budget-begin', goal: 'Check the finish acknowledgement budget',
    url: 'http://127.0.0.1:43127/customers',
    criteria: [
      { id: 'case10-slow-readonly', path: 'marker', equals: 'slow-ok' },
      { id: 'case11-idempotent-readonly', path: 'marker', equals: 'idem-a' }
    ]
  } })).structuredContent.data;

  const observe = async (requestId, marker) => {
    const result = (await client.callTool({ name: 'browser_run', arguments: {
      runId: begin.runId, requestId, purpose: 'observe', code: `return { marker: "${marker}" };`
    } })).structuredContent.data;
    return waitForExecution(client, begin.runId, result.executionId);
  };
  const slow = await observe('observe-slow', 'slow-ok');
  const idem = await observe('observe-idem', 'idem-a');

  const note = 'Cases 10/11 passed on an isolated loopback fixture. Case10 returned running, then one run_get status showed the succeeded slow-ok marker. ' +
    'Case11 dispatched once; an identical request returned the same execution and observation, and a changed marker produced an exact REQUEST_CONFLICT. ' +
    'The execution count stayed at two and the fixture logged only GET requests.';
  const finishArgs = {
    runId: begin.runId, requestId: 'finish-budget-a', outcome: 'succeeded', decision: 'no-change', note,
    verification: [
      { criterionId: 'case10-slow-readonly', observationId: slow.observationId },
      { criterionId: 'case11-idempotent-readonly', observationId: idem.observationId }
    ],
    usedMemoryIds: [], updates: [], keepPages: []
  };

  const first = await client.callTool({ name: 'run_finish', arguments: finishArgs });
  const firstBytes = rawLineBytes(first, 2);
  assert.ok(firstBytes <= 8192, `first finish JSON-RPC line is ${firstBytes} bytes`);
  assert.ok(!first.isError);
  assert.equal(first.structuredContent.data.state, 'completed');
  assert.equal(first.structuredContent.data.outcome, 'succeeded');
  assert.equal(first.structuredContent.data.executionCount, 2);
  assert.equal(first.structuredContent.data.records, undefined, 'finish must not inline the evidence ledger');
  assert.equal(first.structuredContent.data.executions, undefined, 'finish must not inline executions');
  assert.deepEqual(first.structuredContent.data.details, { tool: 'run_get', arguments: { runId: begin.runId } });

  // The existing progress semantics are preserved, including the known case10 mismatch.
  const progress = first.structuredContent.data.acceptanceProgress;
  assert.equal(progress.observations, 2);
  assert.equal(progress.criteria.find(item => item.criterionId === 'case10-slow-readonly').status, 'mismatch');
  assert.equal(progress.criteria.find(item => item.criterionId === 'case11-idempotent-readonly').status, 'matched');
  assert.deepEqual(first.structuredContent.data.feedback.verification, finishArgs.verification);
  assert.ok(first.structuredContent.data.readbacks.every(item => item.matchesExpected === true));

  const replay = await client.callTool({ name: 'run_finish', arguments: finishArgs });
  const replayBytes = rawLineBytes(replay, 3);
  assert.ok(replayBytes <= 8192, `replayed finish JSON-RPC line is ${replayBytes} bytes`);
  assert.ok(!replay.isError);
  assert.equal(replay.structuredContent.data.state, 'completed');
  assert.deepEqual(replay.structuredContent.data.acceptanceProgress, progress);
  assert.equal(finishCalls, 1, 'an identical replay must not clean up or execute twice');

  // The full run is still retrievable, including the ledger that finish omitted.
  const full = (await client.callTool({ name: 'run_get', arguments: { runId: begin.runId } })).structuredContent.data;
  assert.equal(full.state, 'completed');
  assert.equal(full.outcome, 'succeeded');
  assert.equal(full.executionCount, 2);
  assert.equal(full.executions.length, 2);
  assert.ok(full.records.length > 0);
  assert.deepEqual(full.acceptanceProgress, progress);

  const conflict = await client.callTool({ name: 'run_finish', arguments: { ...finishArgs, note: 'different' } });
  assert.equal(conflict.isError, true);
  assert.equal(conflict.structuredContent.data.code, 'REQUEST_CONFLICT');
  const closed = await client.callTool({ name: 'run_finish', arguments: { ...finishArgs, requestId: 'finish-budget-b' } });
  assert.equal(closed.isError, true);
  assert.equal(closed.structuredContent.data.code, 'RUN_CLOSED');
});

test('run_finish acknowledgement stays bounded for a 2500-byte note', async t => {
  const adapter = {
    async run(options) {
      const marker = options.code.match(/marker:\s*"([^"]+)"/)?.[1] ?? null;
      return { state: 'succeeded', result: marker === null ? null : { marker }, spaceId: 41, executionStopped: true };
    },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };
  const service = createService({ dataDir: temporaryDirectory(), egoAdapter: adapter, waitMs: 5 });
  const client = await withMcp(t, service);
  const begin = (await client.callTool({ name: 'run_begin', arguments: {
    requestId: 'budget-long-note-begin', goal: 'Check the finish acknowledgement budget with a long note',
    url: 'http://127.0.0.1:43127/customers',
    criteria: [
      { id: 'case10-slow-readonly', path: 'marker', equals: 'slow-ok' },
      { id: 'case11-idempotent-readonly', path: 'marker', equals: 'idem-a' }
    ]
  } })).structuredContent.data;
  const observe = async (requestId, marker) => {
    const result = (await client.callTool({ name: 'browser_run', arguments: {
      runId: begin.runId, requestId, purpose: 'observe', code: `return { marker: "${marker}" };`
    } })).structuredContent.data;
    return waitForExecution(client, begin.runId, result.executionId);
  };
  const slow = await observe('observe-slow', 'slow-ok');
  const idem = await observe('observe-idem', 'idem-a');
  const note = 'x'.repeat(2500);
  const finishArgs = {
    runId: begin.runId, requestId: 'finish-long-note', outcome: 'succeeded', decision: 'no-change', note,
    verification: [
      { criterionId: 'case10-slow-readonly', observationId: slow.observationId },
      { criterionId: 'case11-idempotent-readonly', observationId: idem.observationId }
    ],
    usedMemoryIds: [], updates: [], keepPages: []
  };

  const first = await client.callTool({ name: 'run_finish', arguments: finishArgs });
  assert.ok(rawLineBytes(first, 2) <= 8192, `first finish JSON-RPC line is ${rawLineBytes(first, 2)} bytes`);
  assert.ok(!first.isError);
  assert.equal(first.structuredContent.data.feedback.note.bytes, 2500);
  assert.notEqual(first.structuredContent.data.feedback.note.preview, note);
  assert.deepEqual(first.structuredContent.data.feedback.verification, finishArgs.verification);
  assert.equal(first.structuredContent.data.acceptanceProgress.criteria
    .find(item => item.criterionId === 'case10-slow-readonly').status, 'mismatch');
  assert.equal(first.structuredContent.data.acceptanceProgress.criteria
    .find(item => item.criterionId === 'case11-idempotent-readonly').status, 'matched');

  const replay = await client.callTool({ name: 'run_finish', arguments: finishArgs });
  assert.ok(rawLineBytes(replay, 3) <= 8192, `replayed finish JSON-RPC line is ${rawLineBytes(replay, 3)} bytes`);
  assert.ok(!replay.isError);

  const full = (await client.callTool({ name: 'run_get', arguments: { runId: begin.runId } })).structuredContent.data;
  assert.equal(full.feedback.note, note, 'the complete note must remain readable through run_get');
  assert.equal(full.executionCount, 2);
  assert.equal(full.executions.length, 2);
});

test('run_finish measures the actual long JSON-RPC id, not a placeholder', async t => {
  const adapter = {
    async run(options) {
      const marker = options.code.match(/marker:\s*"([^"]+)"/)?.[1] ?? null;
      return { state: 'succeeded', result: marker === null ? null : { marker }, spaceId: 41, executionStopped: true };
    },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };
  const service = createService({ dataDir: temporaryDirectory(), egoAdapter: adapter, waitMs: 5 });
  const client = await withMcp(t, service);
  const begin = (await client.callTool({ name: 'run_begin', arguments: {
    requestId: 'budget-long-id-begin', goal: 'Check a long JSON-RPC id against the finish budget',
    url: 'http://127.0.0.1:43127/customers',
    criteria: [
      { id: 'case10-slow-readonly', path: 'marker', equals: 'slow-ok' },
      { id: 'case11-idempotent-readonly', path: 'marker', equals: 'idem-a' }
    ]
  } })).structuredContent.data;
  const observe = async (requestId, marker) => {
    const result = (await client.callTool({ name: 'browser_run', arguments: {
      runId: begin.runId, requestId, purpose: 'observe', code: `return { marker: "${marker}" };`
    } })).structuredContent.data;
    return waitForExecution(client, begin.runId, result.executionId);
  };
  const slow = await observe('observe-slow', 'slow-ok');
  const idem = await observe('observe-idem', 'idem-a');
  const note = 'x'.repeat(2500);
  const finishArgs = {
    runId: begin.runId, requestId: 'finish-long-id', outcome: 'succeeded', decision: 'no-change', note,
    verification: [
      { criterionId: 'case10-slow-readonly', observationId: slow.observationId },
      { criterionId: 'case11-idempotent-readonly', observationId: idem.observationId }
    ],
    usedMemoryIds: [], updates: [], keepPages: []
  };
  // A real MCP request id can be any JSON string. The service receives it from
  // the transport's extra.requestId and must measure the exact envelope.
  const envelopeId = 'r'.repeat(4001);
  const first = await service.finish(finishArgs, { envelopeId });
  const firstBytes = dataLineBytes(first, envelopeId);
  assert.ok(firstBytes <= 8192, `first finish JSON-RPC line with long id is ${firstBytes} bytes`);
  assert.equal(first.state, 'completed');
  assert.equal(first.outcome, 'succeeded');
  assert.deepEqual(first.feedback.verification, finishArgs.verification);
  assert.equal(first.acceptanceProgress.criteria
    .find(item => item.criterionId === 'case10-slow-readonly').status, 'mismatch');
  assert.equal(first.acceptanceProgress.criteria
    .find(item => item.criterionId === 'case11-idempotent-readonly').status, 'matched');

  const replay = await service.finish(finishArgs, { envelopeId });
  assert.equal(dataLineBytes(replay, envelopeId), firstBytes, 'the replay must fit the same actual envelope');
  assert.deepEqual(replay.feedback.verification, finishArgs.verification);

  const full = (await client.callTool({ name: 'run_get', arguments: { runId: begin.runId } })).structuredContent.data;
  assert.equal(full.feedback.note, note, 'the complete note must remain readable through run_get');
  assert.equal(full.executionCount, 2);
  assert.equal(full.executions.length, 2);
});

test('run_finish marks an id-only budget impossibility instead of claiming a fit', async t => {
  const adapter = {
    async run(options) {
      const marker = options.code.match(/marker:\s*"([^"]+)"/)?.[1] ?? null;
      return { state: 'succeeded', result: marker === null ? null : { marker }, spaceId: 41, executionStopped: true };
    },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };
  const service = createService({ dataDir: temporaryDirectory(), egoAdapter: adapter, waitMs: 5 });
  const client = await withMcp(t, service);
  const begin = (await client.callTool({ name: 'run_begin', arguments: {
    requestId: 'budget-impossible-id-begin', goal: 'Check an id that cannot fit the finish budget',
    url: 'http://127.0.0.1:43127/customers',
    criteria: [
      { id: 'case10-slow-readonly', path: 'marker', equals: 'slow-ok' },
      { id: 'case11-idempotent-readonly', path: 'marker', equals: 'idem-a' }
    ]
  } })).structuredContent.data;
  const observe = async (requestId, marker) => {
    const result = (await client.callTool({ name: 'browser_run', arguments: {
      runId: begin.runId, requestId, purpose: 'observe', code: `return { marker: "${marker}" };`
    } })).structuredContent.data;
    return waitForExecution(client, begin.runId, result.executionId);
  };
  const slow = await observe('observe-slow', 'slow-ok');
  const idem = await observe('observe-idem', 'idem-a');
  const finishArgs = {
    runId: begin.runId, requestId: 'finish-impossible-id', outcome: 'succeeded', decision: 'no-change',
    note: 'The id alone exceeds the budget', verification: [
      { criterionId: 'case10-slow-readonly', observationId: slow.observationId },
      { criterionId: 'case11-idempotent-readonly', observationId: idem.observationId }
    ], usedMemoryIds: [], updates: [], keepPages: []
  };
  // No JSON-RPC envelope can fit this id plus even the irreducible receipt.
  const envelopeId = 'i'.repeat(9000);
  const data = await service.finish(finishArgs, { envelopeId });
  assert.equal(data.state, 'completed');
  assert.equal(data.outcome, 'succeeded');
  assert.equal(data.feedback, undefined, 'unfitting detail is left to run_get');
  assert.deepEqual(data.details, { tool: 'run_get', arguments: { runId: begin.runId } });
  assert.equal(data.budget.reason, 'request-id');
  assert.ok(data.budget.requestIdBytes > 8192);
  assert.ok(data.budget.minimumLineBytes > 8192);
  assert.equal(data.budget.limit, 8192);
});

test('run_finish collapses repeated verification bindings while run_get keeps all of them', async t => {
  const adapter = {
    async run(options) {
      const marker = options.code.match(/marker:\s*"([^"]+)"/)?.[1] ?? null;
      return { state: 'succeeded', result: marker === null ? null : { marker }, spaceId: 41, executionStopped: true };
    },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };
  const service = createService({ dataDir: temporaryDirectory(), egoAdapter: adapter, waitMs: 5 });
  const client = await withMcp(t, service);
  const begin = (await client.callTool({ name: 'run_begin', arguments: {
    requestId: 'budget-repeat-bindings-begin', goal: 'Check repeated verification bindings against the finish budget',
    url: 'http://127.0.0.1:43127/customers',
    criteria: [
      { id: 'case10-slow-readonly', path: 'marker', equals: 'slow-ok' },
      { id: 'case11-idempotent-readonly', path: 'marker', equals: 'idem-a' }
    ]
  } })).structuredContent.data;
  const observe = async (requestId, marker) => {
    const result = (await client.callTool({ name: 'browser_run', arguments: {
      runId: begin.runId, requestId, purpose: 'observe', code: `return { marker: "${marker}" };`
    } })).structuredContent.data;
    return waitForExecution(client, begin.runId, result.executionId);
  };
  const slow = await observe('observe-slow', 'slow-ok');
  const idem = await observe('observe-idem', 'idem-a');
  const pairA = { criterionId: 'case10-slow-readonly', observationId: slow.observationId };
  const pairB = { criterionId: 'case11-idempotent-readonly', observationId: idem.observationId };
  const verification = Array.from({ length: 72 }, (_, index) => index % 2 === 0 ? pairA : pairB);
  const finishArgs = {
    runId: begin.runId, requestId: 'finish-repeat-bindings', outcome: 'succeeded', decision: 'no-change',
    note: 'Repeated valid bindings', verification, usedMemoryIds: [], updates: [], keepPages: []
  };

  const first = await client.callTool({ name: 'run_finish', arguments: finishArgs });
  assert.ok(rawLineBytes(first, 2) <= 8192, `first finish JSON-RPC line is ${rawLineBytes(first, 2)} bytes`);
  assert.ok(!first.isError);
  assert.equal(first.structuredContent.data.feedback.verification.length, 2);
  assert.equal(first.structuredContent.data.feedback.verificationCount, 72);
  assert.deepEqual(first.structuredContent.data.feedback.verification, [pairA, pairB]);

  const replay = await client.callTool({ name: 'run_finish', arguments: finishArgs });
  assert.ok(rawLineBytes(replay, 3) <= 8192, `replayed finish JSON-RPC line is ${rawLineBytes(replay, 3)} bytes`);
  assert.equal(replay.structuredContent.data.feedback.verificationCount, 72);

  const full = (await client.callTool({ name: 'run_get', arguments: { runId: begin.runId } })).structuredContent.data;
  assert.equal(full.feedback.verification.length, 72, 'run_get must retain every persisted binding');
  assert.equal(full.executionCount, 2);
});

test('run_finish acknowledgement also stays bounded for a failed outcome with a handoff', async t => {
  const adapter = {
    async run() { return { state: 'succeeded', result: { marker: 'idem-a' }, spaceId: 41, executionStopped: true }; },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };
  const service = createService({ dataDir: temporaryDirectory(), egoAdapter: adapter, waitMs: 5 });
  const client = await withMcp(t, service);
  const begin = (await client.callTool({ name: 'run_begin', arguments: {
    requestId: 'budget-failed-begin', goal: 'Fail with a bounded acknowledgement',
    url: 'http://127.0.0.1:43127/customers', criteria: []
  } })).structuredContent.data;
  const result = (await client.callTool({ name: 'browser_run', arguments: {
    runId: begin.runId, requestId: 'observe', purpose: 'observe', code: 'return { marker: "idem-a" };'
  } })).structuredContent.data;
  await waitForExecution(client, begin.runId, result.executionId);
  const partialHandoff = { reason: 'business_incomplete', remaining: 'Sync has not run.',
    observedSteps: [{ step: 'Opened the target page', observationId: result.observationId }] };
  const finish = await client.callTool({ name: 'run_finish', arguments: {
    runId: begin.runId, requestId: 'finish-failed', outcome: 'unknown', partialHandoff
  } });
  assert.ok(rawLineBytes(finish, 2) <= 8192);
  assert.ok(!finish.isError);
  assert.equal(finish.structuredContent.data.state, 'needs_verification');
  assert.equal(finish.structuredContent.data.outcome, 'unknown');
  assert.deepEqual(finish.structuredContent.data.feedback.partialHandoff, partialHandoff);
});

test('run_finish never reports unknown cleanup dispatch as false, even after compaction', async t => {
  for (const [label, dispatch] of [['absent', undefined], ['null', null], ['false', false]]) {
    await t.test(label, async t => {
      let calls = 0;
      const adapter = {
        async run() { return { state: 'succeeded', result: { ok: true }, spaceId: 41, executionStopped: true }; },
        async finish() {
          calls++;
          return { state: 'failed', executionStopped: true,
            ...(dispatch === undefined ? {} : { finishDispatched: dispatch }),
            error: { code: 'EGO_TIMEOUT', message: 'Cleanup may have dispatched', mayHaveLateEffects: true } };
        }
      };
      const service = createService({ dataDir: temporaryDirectory(), egoAdapter: adapter, waitMs: 5 });
      const client = await withMcp(t, service);
      const call = async (name, args) => client.callTool({ name, arguments: args });
      const run = (await call('run_begin', { requestId: 'begin', goal: 'Verify cleanup receipt',
        url: 'https://example.test/', criteria: [] })).structuredContent.data;
      const read = (await call('browser_run', { runId: run.runId, requestId: 'read',
        purpose: 'observe', code: 'return { ok: true };' })).structuredContent.data;
      await waitForExecution(client, run.runId, read.executionId);
      const args = { runId: run.runId, requestId: 'final', outcome: 'failed', note: 'x'.repeat(9000) };
      const result = await call('run_finish', args);
      const data = result.structuredContent.data;
      assert.ok(rawLineBytes(result) <= 8192);
      assert.notEqual(typeof data.feedback.note, 'string', 'exercise the compact note');
      assert.equal(data.cleanup.state, 'failed');
      assert.equal(data.cleanup.error.mayHaveLateEffects, true);
      assert.equal(Object.hasOwn(data.cleanup, 'finishDispatched'), dispatch === false);
      if (dispatch === false) assert.equal(data.cleanup.finishDispatched, false);
      const replay = await call('run_finish', args);
      assert.deepEqual(replay.structuredContent.data.cleanup, data.cleanup);
      const full = (await call('run_get', { runId: run.runId })).structuredContent.data;
      assert.equal(full.feedback.note, args.note);
      assert.equal(full.cleanup.finishDispatched, dispatch);
      const retry = await call('run_finish', { ...args, requestId: 'retry', retryCleanup: true });
      if (dispatch === false) {
        assert.notEqual(retry.isError, true);
        assert.equal(calls, 2);
      } else {
        assert.equal(retry.structuredContent.data.code, 'CLEANUP_OUTCOME_UNKNOWN');
        assert.equal(calls, 1);
      }
    });
  }
});
