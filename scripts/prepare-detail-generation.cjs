'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const { queryCalls } = require('./scan-readonly.cjs');

function trainingBrief(round, candidateDir) {
  assert.ok(round.purpose === 'observe' && round.state === 'succeeded' && round.observationId &&
    !round.scriptCache && !round.businessTool);
  assert.ok(queryCalls(round.code).some(key => /^GET \/.*\/bill\/detail$/.test(key)));
  assert.ok(/\.nsummny\b/.test(round.code) && /\.(?:billcode|code)\b/.test(round.code));
  // Send a contract, never the historical program, response, endpoint prefix or identifiers.
  return [
    'Write a single candidate file ' + path.join(candidateDir, 'probe.mjs') + ' and finish. Use only this training brief. Do not inspect other runs, files, network or browser sessions.',
    'Export async function probe({page,input}). The observed task reads a bill code and header amount with one same-origin GET on a bill/detail resource.',
    'Require nonempty strings detailPath, billnum, serviceCode, id, expectedCode. Only permit absolute same-origin paths of ordinary letter, digit, underscore or hyphen segments ending in /bill/detail; reject hosts, query strings and dot segments.',
    'Use page.evaluate(callback,args), URLSearchParams, same-origin credentials and no redirect following. Send billnum, serviceCode, id, terminalType=1 and locale=zh_CN.',
    'Reject HTTP and business errors (code when present must equal 200, errcode when present must equal 0, numeric or string). Use reply.data.bill or reply.data. Check returned billcode or code against expectedCode; reject absent or different codes.',
    'Return only {billCode,amount}, taking amount from nsummny. Require a finite number or nonempty numeric string; preserve zero. Throw on missing or invalid values. Exclude record identifiers and deployment-specific constants from source. No third-party dependencies.'
  ].join('\n');
}

async function main() {
  const [database, train, sequence, directory, flag, projectId] = process.argv.slice(2);
  assert.ok(database && train && sequence && directory, 'Supply DATABASE TRAIN_RUN SEQUENCE STAGING_DIR [--yoncode-project PROJECT_ID]');
  assert.ok((!flag && !projectId) || (flag === '--yoncode-project' && projectId), 'Unexpected arguments');
  const db = new DatabaseSync(database, {readOnly:true});
  let prompt;
  try {
    const entry = db.prepare(`SELECT json FROM entities WHERE kind='execution' AND json_extract(json,'$.runId')=?
      AND json_extract(json,'$.sequence')=?`).get(train, Number(sequence));
    assert.ok(entry, 'Training observation not found');
    prompt = trainingBrief(JSON.parse(entry.json), path.resolve(directory));
  } finally { db.close(); }
  if (!flag) return console.log(prompt);
  assert.equal(fs.readdirSync(directory).length, 0, 'Use a fresh empty staging directory outside the registry');
  const {port} = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.yoncode/kanban-server.json'), 'utf8'));
  assert.ok(Number.isInteger(Number(port)) && Number(port) > 0 && Number(port) <= 65535);
  async function post(route, payload) {
    const response = await fetch('http://127.0.0.1:' + port + '/api' + route, {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json','X-Yoncode-Kanban':'1'},
      body:JSON.stringify(payload)
    });
    if (!response.ok) throw new Error('YonCode request failed: HTTP ' + response.status);
    return response.json();
  }
  const task = await post('/tasks', {projectId,title:'Generate read-only bill-detail candidate'});
  console.log(JSON.stringify({taskId:task.id}));
  const run = await post('/tasks/' + encodeURIComponent(task.id) + '/attempts', {prompt,agentId:'yoncode-default'});
  console.log(JSON.stringify({attemptId:run.id,status:run.status}));
}

module.exports = {trainingBrief};
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
