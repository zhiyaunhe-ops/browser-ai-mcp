'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readYoncodeHandoff } = require('../src/yoncode-handoff-status');

test('YonCode completion binds the deadline to the exact completed handoff', async () => {
  const createdAt = Date.parse('2026-11-30T06:52:50Z');
  const submittedAt = createdAt + 5000;
  const updatedAt = new Date(submittedAt + 6000).toISOString();
  const requestId = 'finish-57';
  const runId = 'run-123';
  let status = 'RUNNING';
  const run = { runId, createdAt, feedback: { requestId, submittedAt } };
  const calls = [];
  function event(id, request) {
    return { sessionUpdate: 'tool_call', title: 'mcp__browser-ai__run_finish',
      rawInput: JSON.stringify({ runId: id, requestId: request }) };
  }
  const get = async route => {
    calls.push(route);
    switch (route) {
      case '/projects': return [{ id: 'project' }];
      case '/projects/project/tasks': return [{ id: 'task', updatedAt }];
      case '/tasks/task/attempts': return [
        { id: 'unrelated', status: 'COMPLETED', createdAt: new Date(createdAt - 10).toISOString(),
          updatedAt: new Date(Date.parse(updatedAt) + 100).toISOString() },
        { id: 'related', status, updatedAt, createdAt: new Date(createdAt - 10).toISOString() }
      ];
      case '/attempts/unrelated/logs': return [event(runId, 'different-request')];
      case '/attempts/related/logs': return [event(runId, requestId)];
      case '/attempts/related': return { id: 'related', status, updatedAt };
      default: throw Error(route);
    }
  };
  assert.deepEqual(await readYoncodeHandoff(run, null, get), { attemptId: 'related', endedAt: null });
  status = 'COMPLETED';
  calls.length = 0;
  assert.deepEqual(await readYoncodeHandoff(run, 'related', get), { attemptId: 'related', endedAt: Date.parse(updatedAt) });
  assert.deepEqual(calls, ['/attempts/related']);
});

test('an unavailable YonCode backend cannot supply a completion timestamp', async () => {
  const run = { feedback: { requestId: 'fixture', submittedAt: 100 } };
  const result = await readYoncodeHandoff(run, 'related', async () => { throw Error('offline'); });
  assert.equal(result, null);
});
