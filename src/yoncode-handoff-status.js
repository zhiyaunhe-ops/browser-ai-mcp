'use strict';

const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');

const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'STOPPED']);
const hostPath = join(homedir(), '.yoncode', 'kanban-server.json');
const idSegment = value => encodeURIComponent(value);
const time = value => Date.parse(value);

function kanbanClient() {
  const { port } = JSON.parse(readFileSync(hostPath, 'utf8'));
  const number = Number(port);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error('Invalid YonCode Kanban port');
  return async path => {
    const result = await fetch(`http://127.0.0.1:${number}/api${path}`, {
      redirect: 'error', signal: AbortSignal.timeout(2500)
    });
    if (!result.ok) throw new Error('YonCode Kanban status unavailable');
    return result.json();
  };
}

function matchesHandoff(events, run) {
  return events.some(event => {
    if (event.sessionUpdate !== 'tool_call' || !event.title?.endsWith('__run_finish')) return false;
    try {
      const args = JSON.parse(event.rawInput);
      return args.runId === run.runId && args.requestId === run.feedback?.requestId;
    } catch {
      return false;
    }
  });
}

async function attemptForHandoff(get, run) {
  const projects = await get('/projects');
  const lists = await Promise.all(projects.map(project => get(`/projects/${idSegment(project.id)}/tasks`)));
  const tasks = lists.flat().filter(task => time(task.updatedAt) >= run.createdAt);
  const attempts = (await Promise.all(tasks.map(task => get(`/tasks/${idSegment(task.id)}/attempts`)))).flat()
    .filter(attempt => time(attempt.createdAt) <= run.feedback.submittedAt && time(attempt.updatedAt) >= run.createdAt)
    .sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  for (const attempt of attempts) {
    if (matchesHandoff(await get(`/attempts/${idSegment(attempt.id)}/logs`), run)) return attempt;
  }
}

async function readYoncodeHandoff(run, attemptId, get) {
  if (!run.feedback?.requestId) return null;
  try {
    get ||= kanbanClient();
    const attempt = attemptId ? await get(`/attempts/${idSegment(attemptId)}`) : await attemptForHandoff(get, run);
    if (!attempt) return null;
    const endedAt = time(attempt.updatedAt);
    return { attemptId: attempt.id, endedAt: TERMINAL.has(attempt.status) && Number.isFinite(endedAt) &&
      endedAt >= run.feedback.submittedAt ? endedAt : null };
  } catch {
    return null;
  }
}

module.exports = { readYoncodeHandoff };
