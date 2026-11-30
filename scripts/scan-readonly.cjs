'use strict';

const acorn = require('acorn');
const { DatabaseSync } = require('node:sqlite');

// Count recognizable query calls, not all browser activity. Do not execute historical code.
function queryCalls(source) {
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true });
  } catch { return []; }
  const keys = new Set();
  let ambiguous = false;
  function visit(n) {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'CallExpression' && (n.callee?.name === 'fetch' || n.callee?.property?.name === 'fetch')) {
      const [url, options] = n.arguments;
      const prefix = url?.type === 'Literal' ? url.value :
        url?.type === 'TemplateLiteral' && (!url.expressions.length || url.quasis[0].value.cooked?.includes('?'))
          ? url.quasis[0].value.cooked : undefined;
      const pathname = typeof prefix === 'string' && prefix.split(/[?#]/, 1)[0];
      const props = options?.properties || [];
      const methodProp = props.find(p => (p.key?.name || p.key?.value) === 'method');
      const method = methodProp ? methodProp.value?.value : 'GET';
      const verb = typeof method === 'string' ? method.toUpperCase() : '';
      if ((options && options.type !== 'ObjectExpression') || props.some(p => p.type === 'SpreadElement' || p.computed) ||
          !['GET', 'POST'].includes(verb) || !/^\/(?!\/)[\w./-]+$/.test(pathname || '') ||
          !/\/(?:detail|list|listRules|getfebill|load|find|search|query)$/i.test(pathname)) {
        ambiguous = true;
      } else keys.add(verb + ' ' + pathname);
    }
    for (const child of Object.values(n)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  }
  visit(ast);
  return ambiguous ? [] : [...keys];
}

function scan(db, start, end) {
  const all = new Set();
  const groups = new Map();
  let executions = 0;
  let observations = 0;
  for (const { json } of db.prepare(`SELECT json FROM entities WHERE kind='execution'
    AND json_extract(json,'$.startedAt') >= ? AND json_extract(json,'$.startedAt') < ?
    ORDER BY json_extract(json,'$.startedAt')`).iterate(start, end)) {
    const row = JSON.parse(json);
    executions++;
    all.add(row.runId);
    if (row.purpose !== 'observe' || row.state !== 'succeeded' || !row.observationId || row.scriptCache || row.businessTool) continue;
    observations++;
    for (const key of queryCalls(row.code)) {
      if (!groups.has(key)) groups.set(key, { key, runs: new Set(), rounds: 0 });
      const group = groups.get(key);
      group.runs.add(row.runId);
      group.rounds++;
    }
  }
  const operations = [...groups.values()].filter(g => g.runs.size >= 2)
    .map(g => ({ operation: g.key, runs: g.runs.size, rounds: g.rounds, runIds: [...g.runs].sort() }))
    .sort((a,b) => b.runs - a.runs || b.rounds - a.rounds || a.operation.localeCompare(b.operation));
  return { runs: all.size, executions, handwrittenObservations: observations, operations };
}

module.exports = { queryCalls, scan };
if (require.main === module) {
  const [file, from, to] = process.argv.slice(2);
  const start = Date.parse(from), end = Date.parse(to);
  if (!file || ![from,to].every(s => /(?:Z|[+-]\d\d:\d\d)$/.test(s || '')) || !(start < end)) {
    throw new Error('Usage: node scripts/scan-readonly.cjs DATABASE FROM_TIMESTAMP TO_TIMESTAMP (include timezone)');
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try { console.log(JSON.stringify(scan(db, start, end), null, 2)); } finally { db.close(); }
}
