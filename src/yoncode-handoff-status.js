'use strict';

const http = require('node:http');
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
  // This is a local host API, even in YonCode sessions configured with an HTTP proxy.
  return path => new Promise((resolve, reject) => {
    const request = http.get({ hostname: '127.0.0.1', port: number, path: '/api' + path,
      agent: false, signal: AbortSignal.timeout(2500) }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('YonCode Kanban status unavailable'));
        return;
      }
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
  });
}

function matchesHandoff(events, run) {
  return events.some(event => {
    if (event.sessionUpdate !== 'tool_call') return false;
    try {
      const input = typeof event.rawInput === 'string' ? JSON.parse(event.rawInput) : event.rawInput;
      const direct = event.title?.endsWith('__run_finish');
      const viaHost = event.title === 'mcp' && input?.server_name === 'browser-ai' && input.tool_name === 'run_finish';
      if (!direct && !viaHost) return false;
      const args = viaHost ? input.arguments : input;
      return args.runId === run.runId && args.requestId === run.feedback?.requestId;
    } catch {
      return false;
    }
  });
}

async function attemptForHandoff(get, run) {
  const projects = await get('/projects');
  const lists = await Promise.all(projects.map(project => get(`/projects/${idSegment(project.id)}/tasks`)));
  // A running task can retain its start timestamp while new tool events arrive.
  const tasks = lists.flat().filter(task => task.status !== 'DONE' || time(task.updatedAt) >= run.createdAt);
  const attempts = (await Promise.all(tasks.map(task => get(`/tasks/${idSegment(task.id)}/attempts`)))).flat()
    .filter(attempt => time(attempt.createdAt) <= run.feedback.submittedAt &&
      (!TERMINAL.has(attempt.status) || time(attempt.updatedAt) >= run.createdAt))
    .sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  for (const attempt of attempts) {
    if (matchesHandoff(await get(`/attempts/${idSegment(attempt.id)}/logs`), run)) return attempt;
  }
}

async function readYoncodeHandoff(run, attemptId, get) {
  if (!run.feedback?.requestId) return { unmatched: true };
  try {
    get ||= kanbanClient();
    const attempt = attemptId ? await get(`/attempts/${idSegment(attemptId)}`) : await attemptForHandoff(get, run);
    if (!attempt) return attemptId ? null : { unmatched: true };
    const endedAt = time(attempt.updatedAt);
    return { attemptId: attempt.id, endedAt: TERMINAL.has(attempt.status) && Number.isFinite(endedAt) &&
      endedAt >= run.feedback.submittedAt ? endedAt : null };
  } catch (error) {
    // Standalone YonCode sessions may have no local Kanban endpoint.
    if (!attemptId && error.code === 'ENOENT') return { unmatched: true };
    return null;
  }
}

module.exports = { readYoncodeHandoff };
