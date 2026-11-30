'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const acorn = require('acorn');
const { queryCalls } = require('./scan-readonly.cjs');

function walk(node, all = []) {
  if (!node || typeof node !== 'object') return all;
  if (node.type) all.push(node);
  for (const child of Object.values(node)) walk(child, all);
  return all;
}

// This adapter accepts literal request arguments and direct recorded projections.
// Ambiguous or transformed observations require a separate adapter.
function detailObservation(row) {
  assert.ok(row.purpose === 'observe' && row.state === 'succeeded' && row.observationId && !row.scriptCache && !row.businessTool);
  const calls = queryCalls(row.code);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^GET \/.*\/bill\/detail$/);
  const tree = walk(acorn.parse(row.code, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }));
  const requests = tree.filter(n => n.type === 'CallExpression' && (n.callee.name === 'fetch' || n.callee.property?.name === 'fetch'));
  assert.equal(requests.length, 1);
  const expr = requests[0].arguments[0];
  let relative;
  if (expr.type === 'Literal') relative = expr.value;
  else {
    assert.equal(expr.type, 'TemplateLiteral');
    relative = expr.quasis[0].value.cooked;
    expr.expressions.forEach((v, i) => {
      assert.equal(v.type, 'Identifier');
      const defs = tree.filter(n => n.type === 'VariableDeclarator' && n.id.name === v.name);
      assert.equal(defs.length, 1);
      assert.equal(defs[0].init.type, 'Literal');
      relative += defs[0].init.value + expr.quasis[i + 1].value.cooked;
    });
  }
  const url = new URL(relative, 'https://fixture.invalid');
  assert.equal(url.origin, 'https://fixture.invalid');
  const request = { detailPath: url.pathname };
  for (const key of ['id', 'billnum', 'serviceCode', 'locale', 'terminalType']) {
    assert.equal(url.searchParams.getAll(key).length, 1);
    request[key] = url.searchParams.get(key);
    assert.ok(request[key]);
  }
  assert.deepEqual([...url.searchParams.keys()].sort(), ['billnum', 'id', 'locale', 'serviceCode', 'terminalType']);
  const returns = tree.filter(n => n.type === 'ReturnStatement' && n.argument?.type === 'ObjectExpression');
  for (const statement of returns) {
    const fields = statement.argument.properties;
    for (const identity of fields) {
      const code = identity.value;
      if (code?.type !== 'MemberExpression' || code.computed || !['code','billcode'].includes(code.property.name)) continue;
      const amount = fields.find(p => p.value?.type === 'MemberExpression' && !p.value.computed &&
        p.value.object.name === code.object.name && p.value.property.name === 'nsummny');
      if (!amount || !code.object.name) continue;
      const billCode = row.result?.[identity.key.name];
      const total = row.result?.[amount.key.name];
      if (typeof billCode === 'string' && billCode && (typeof total === 'number' ||
          (typeof total === 'string' && total.trim())) && Number.isFinite(Number(total))) {
        return { request, codeField: code.property.name, billCode, total };
      }
    }
  }
  throw new Error('The recorded result lacks a directly projected bill code and header amount');
}

async function replay(source, request, expectedCode, response, status = 200) {
  const { detailPath, ...params } = request;
  const sent = [];
  const browser = {
    URL, URLSearchParams, location: { origin: 'https://fixture.invalid' },
    fetch: async (address, options = {}) => {
      sent.push({ url: new URL(address, 'https://fixture.invalid'), options });
      return { ok: status === 200, status, json: async () => response, text: async () => JSON.stringify(response) };
    }
  };
  const sandbox = {
    input: { detailPath, id: params.id, billnum: params.billnum, serviceCode: params.serviceCode, expectedCode },
    page: { evaluate: (callback, args) => vm.runInNewContext('(' + callback.toString() + ')(args)',
      { ...browser, args }, { timeout: 2000 }) }
  };
  const program = source.replace(/^export\s+(?=async function probe\b)/m, '');
  let value, error;
  try { value = await vm.runInNewContext(program + '\nprobe({page,input})', sandbox, { timeout: 2000 }); }
  catch (e) { error = e; }
  // A defective request must never count as a passing negative.
  if (error?.code === 'ERR_ASSERTION') throw error;
  assert.equal(sent.length, 1, 'Expected exactly one query');
  const [{ url, options }] = sent;
  assert.equal(url.origin, 'https://fixture.invalid');
  assert.equal(url.pathname, detailPath);
  assert.deepEqual(Object.fromEntries(url.searchParams), params);
  assert.equal([...url.searchParams].length, Object.keys(params).length);
  assert.equal((options.method || 'GET').toUpperCase(), 'GET');
  assert.equal(options.body, undefined);
  assert.ok(['manual', 'error'].includes(options.redirect));
  assert.equal(options.credentials, 'same-origin');
  if (error) throw error;
  return JSON.parse(JSON.stringify(value));
}

async function verify(source, raw, reference) {
  assert.equal(raw.runId, reference.runId);
  assert.ok(reference.sequence > raw.sequence && reference.observationId !== raw.observationId);
  const sample = detailObservation(raw);
  const oracle = detailObservation(reference);
  assert.deepEqual(sample.request, oracle.request);
  assert.equal(sample.billCode, oracle.billCode);
  assert.equal(Number(sample.total), Number(oracle.total));
  assert.equal(raw.result.status, 200);
  assert.equal(String(raw.result.code), '200');
  const record = { [sample.codeField]: sample.billCode, nsummny: sample.total };
  const check = (expected, data) => replay(source, sample.request, expected, { code: raw.result.code, data }, raw.result.status);
  const positive = await check(oracle.billCode, record);
  assert.deepEqual(positive, { billCode: oracle.billCode, amount: Number(oracle.total) });
  await assert.rejects(check(oracle.billCode + '-different', record), e => e.code !== 'ERR_ASSERTION');
  await assert.rejects(check(oracle.billCode, { [sample.codeField]: sample.billCode }), e => e.code !== 'ERR_ASSERTION');
  return { positive: true, wrongTargetRejected: true, missingAmountRejected: true,
    inputObservation: raw.observationId, referenceObservation: reference.observationId };
}

function admit(bytes, manifest, registry) {
  const header = manifest.match(/^---\r?\n(\{[\s\S]*?\})\r?\n---(?:\r?\n|$)/);
  assert.ok(header, 'Missing staged manifest');
  const metadata = JSON.parse(header[1]);
  assert.match(metadata.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.equal(metadata.entry, 'probe.mjs');
  assert.equal(metadata.purpose, 'observe');
  const root = fs.realpathSync(registry);
  const dest = path.join(root, metadata.id);
  if (fs.existsSync(dest)) throw new Error('Package exists; review an update separately');
  const staging = fs.mkdtempSync(path.join(path.dirname(root), '.query-admission-'));
  try {
    fs.writeFileSync(path.join(staging, 'probe.mjs'), bytes, {flag:'wx'});
    fs.writeFileSync(path.join(staging, 'SKILL.md'), manifest, {flag:'wx'});
    fs.renameSync(staging, dest);
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, {recursive:true});
  }
  return metadata.id;
}

module.exports = { verify, replay, detailObservation };
if (require.main === module) (async () => {
  const [file, train, holdout, inputSeq, oracleSeq, candidate, pinned, flag, registry] = process.argv.slice(2);
  assert.ok(file && train && holdout && train !== holdout && pinned, 'Supply DATABASE TRAIN HOLDOUT INPUT_SEQ ORACLE_SEQ CANDIDATE SHA256');
  assert.ok((!flag && !registry) || (flag === '--admit' && registry), 'Optional admission: --admit EXISTING_REGISTRY');
  const bytes = fs.readFileSync(candidate);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), pinned.toLowerCase(), 'Candidate changed');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.ok(db.prepare("SELECT 1 FROM entities WHERE kind='run' AND id=?").get(train));
    const read = sequence => JSON.parse(db.prepare(`SELECT json FROM entities WHERE kind='execution'
      AND json_extract(json,'$.runId')=? AND json_extract(json,'$.sequence')=?`).get(holdout, Number(sequence)).json);
    const result = await verify(bytes.toString('utf8'), read(inputSeq), read(oracleSeq));
    if (flag) result.admitted = admit(bytes, fs.readFileSync(path.join(path.dirname(candidate), 'SKILL.md'), 'utf8'), registry);
    console.log(JSON.stringify(result));
  } finally { db.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
