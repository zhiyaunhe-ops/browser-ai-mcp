'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ScriptCache } = require('../src/script-cache');
const { scan, queryCalls } = require('../scripts/scan-readonly.cjs');
const { verify, replay } = require('../scripts/verify-detail-candidate.cjs');
const proceduresDir = path.join(__dirname, '../procedures');
const source = fs.readFileSync(path.join(proceduresDir, 'bill-detail-header-amount/probe.mjs'), 'utf8');
const request = { detailPath: '/demo/bill/detail', id: 'demo-1', billnum: 'demo', serviceCode: 'demo',
  locale: 'zh_CN', terminalType: '1' };
function row(runId, sequence) {
  return { runId, sequence, startedAt: 10, purpose: 'observe', state: 'succeeded', observationId: runId + sequence,
    code: "const r=await page.fetch('/demo/bill/detail?id=demo-1&billnum=demo&serviceCode=demo&locale=zh_CN&terminalType=1');" +
      "const j=JSON.parse(r.body); const d=j.data; return {status:r.status, code:j.code, billCode:d.code, total:d.nsummny};",
    result: { status: 200, code: '200', billCode: 'EXAMPLE', total: 0 } };
}

test('ranks independent observed runs, deduplicates retries and excludes cached or ambiguous calls', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE entities(kind TEXT, json TEXT)');
    const insert = db.prepare("INSERT INTO entities VALUES('execution',?)");
    for (const item of [row('one',1), row('one',2), row('two',1), { ...row('three',1), scriptCache:{} },
      {...row('four',1), code:"fetch('/demo/bill/detail');fetch('/demo/save',{method:'POST'})"},
      {...row('boundary',1), startedAt:20}]) insert.run(JSON.stringify(item));
    const result = scan(db, 10, 20);
    assert.equal(result.operations.length, 1);
    assert.equal(result.operations[0].runs, 2);
    assert.equal(result.operations[0].rounds, 3);
    assert.deepEqual(result.operations[0].runIds, ['one','two']);
    assert.deepEqual(queryCalls("fetch('/demo/bill/detail',{...opts})"), []);
  } finally { db.close(); }
});

test('replays independent observations, rejects missing and wrong values, and keeps zero', async () => {
  const input = row('holdout',1), oracle = row('holdout',2);
  const result = await verify(source, input, oracle);
  assert.ok(result.positive && result.wrongTargetRejected && result.missingAmountRejected);
  await assert.rejects(verify(source, input, input));
  await assert.rejects(verify(source, input, {...oracle, result:{...oracle.result,total:45}}));
  const value = await replay(source, request, 'EXAMPLE', { data:{bill:{billcode:'EXAMPLE',nsummny:'0'}} });
  assert.deepEqual(value, {billCode:'EXAMPLE',amount:0});
  await assert.rejects(replay(source,request,'EXAMPLE',{code:-1,data:{code:'EXAMPLE',nsummny:1}}), /business_error/);
  await assert.rejects(replay(source,request,'EXAMPLE',{},404), /http_failure/);
});

test('installed pack matches its business query and binds its read-only source', () => {
  const cache = new ScriptCache({proceduresDir});
  const goals = goal => cache.match({ goal, edition: '旗舰版' }).filter(p => p.id === 'bill-detail-header-amount');
  const [match] = goals('核对报销单表头总金额');
  assert.equal(match.purpose,'observe');
  assert.equal(match.pagePreparation,'same-origin');
  assert.match(match.summary,/同源执行页准备/);
  assert.ok(cache.code(match.id,match.version,match.digest).includes('return await probe({ task, page, input })'));
  assert.deepEqual(goals('查询报销单明细金额'), []);
});



test('generation brief contains only the query contract and no training values', () => {
  const { trainingBrief } = require('../scripts/prepare-detail-generation.cjs');
  const input = row('train',1);
  const brief = trainingBrief(input, '/candidate');
  assert.ok(brief.includes('expectedCode') && brief.includes('nsummny'));
  for (const value of ['demo-1','EXAMPLE','/demo/bill/detail']) assert.equal(brief.includes(value), false);
  assert.throws(() => trainingBrief({...input, purpose:'execute'}, '/candidate'));
});

test('failed evidence cannot admit a package and positive admission preserves pinned bytes', t => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const crypto = require('node:crypto');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'detail-admission-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const file = path.join(root,'records.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE entities(kind TEXT,id TEXT,json TEXT)');
  const insert = db.prepare('INSERT INTO entities VALUES(?,?,?)');
  insert.run('run','train','{}');
  insert.run('execution','train-1',JSON.stringify(row('train',1)));
  insert.run('execution','h1',JSON.stringify(row('holdout',1)));
  insert.run('execution','h2',JSON.stringify(row('holdout',2)));
  db.close();
  const candidate = path.join(proceduresDir,'bill-detail-header-amount/probe.mjs');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(candidate)).digest('hex');
  const registry = path.join(root,'procedures');
  fs.mkdirSync(registry);
  const run = seq => spawnSync(process.execPath, [path.join(__dirname,'../scripts/verify-detail-candidate.cjs'),
    file,'train','holdout','1',seq,candidate,sha,'--admit',registry], {encoding:'utf8'});
  assert.notEqual(run('1').status,0);
  assert.deepEqual(fs.readdirSync(registry),[]);
  const good = run('2');
  assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(good.stdout).admitted,'bill-detail-header-amount');
  assert.deepEqual(fs.readFileSync(path.join(registry,'bill-detail-header-amount/probe.mjs')),fs.readFileSync(candidate));
  assert.notEqual(run('2').status,0);
});
