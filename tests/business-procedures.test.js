'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const vm = require('node:vm');
const { ScriptCache } = require('../src/script-cache');

const cache = new ScriptCache({ proceduresDir: join(__dirname, '../procedures') });

function execution(id) {
  const pkg = cache.load(id);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  return new AsyncFunction('task', 'page', 'input', cache.code(id, pkg.version, pkg.digest));
}

function pageWith(globals) {
  return { evaluate(fn, args) {
    return vm.runInNewContext('(' + fn.toString() + ')(args)', { URL, URLSearchParams, ...globals, args });
  } };
}

test('tax and OCR readback checks actual identity, missing values and ambiguous expense lines', async () => {
  const id = 'expense-invoice-readback';
  for (const goal of ['报销单同号重开核对税额', '验收 OCR 发票映射后的费用行']) {
    assert.deepEqual(cache.match({ goal, edition: '旗舰版' }).map(p => p.id), [id]);
  }
  assert.deepEqual(cache.match({ goal: '核对报销单模板的 VAT 明细列', edition: '旗舰版' }), []);
  assert.deepEqual(cache.match({ goal: '核对 OCR 发票转换模板', edition: '旗舰版' }), []);
  const probe = execution(id);
  const input = { id: '1', code: 'B1', billnum: 'expense', serviceCode: 'expenses', invoiceNo: 'A',
    expected: { header: { ntaxmny: 0 }, expense: { vdef2: 'reference' }, invoice: { ntaxmny: 0 } } };
  const data = { id: '1', code: 'B1', ntaxmny: 0, expensebillbs: [{ id: 'L', vdef2: 'reference' }],
    expinvoicedetails: [{ vinvoiceno: 'A', ntaxmny: 0, unrelated: 'private' }] };
  const page = pageWith({ fetch(url, options) {
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.method || 'GET', 'GET');
    assert.match(url, /^\/yonbip-fi-expsrbsm\/bill\/detail\?/);
    return { ok: true, json: () => ({ code: 200, data }) };
  } });
  const result = await probe(null, page, input);
  assert.equal(result.matches, true);
  assert.equal(JSON.stringify(result).includes('private'), false);
  await assert.rejects(probe(null, page, { ...input, code: 'B2' }), /identity/);
  await assert.rejects(probe(null, page, { ...input, invoiceNo: 'B' }), /uniquely/);
  data.expensebillbs.push({ id: 'other' });
  await assert.rejects(probe(null, page, input), /uniquely/);
  assert.equal((await probe(null, page, { ...input, detailId: 'other' })).matches, false);
  input.detailId = 'L';
  delete data.ntaxmny;
  assert.equal((await probe(null, page, input)).fields.header.ntaxmny.observed, false);
  data.ntaxmny = 5;
  assert.equal((await probe(null, page, input)).matches, false);
});

test('telephone route requires one exact current transaction; no implied menu permission', async () => {
  const id = 'expense-transaction-route';
  const goal = 'ordinary employee telephone allowance native menu and exact card';
  assert.deepEqual(cache.match({ goal, edition: '超级版' }).map(p => p.id), [id]);
  assert.deepEqual(cache.match({ goal, edition: '高级版' }), []);
  assert.deepEqual(cache.match({ goal: '修复电话补贴交易类型', edition: '旗舰版' }), []);
  const entry = { name: 'Telephone Allowance', businessData: { pk_billtype: 'znbzbx_expensebill',
    bustype: '10', bustypecode: 'TEL', servicecode: 'TEL_LIST', isPublish: 1 } };
  const list = [entry];
  const page = pageWith({ fetch(url, opts) {
    assert.match(url, /billType\/bustypes\?/);
    assert.equal(opts.body, '{}');
    return { ok: true, json: () => ({ code: 200, data: { list } }) };
  } });
  const lookup = target => execution(id)(null, page, { target });
  assert.equal((await lookup('TEL')).serviceCode, 'TEL_LIST');
  assert.equal((await lookup('Telephone')).status, 'not_found');
  list.push(entry);
  assert.equal((await lookup('10')).status, 'ambiguous');
});
