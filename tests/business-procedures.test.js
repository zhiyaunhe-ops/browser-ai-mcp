'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const vm = require('node:vm');
const { ScriptCache } = require('../src/script-cache');

const cache = new ScriptCache({ proceduresDir: join(__dirname, '../procedures') });
const draftId = 'expense-draft-field-readback';
const labelsId = 'voucher-locale-labels';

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

test('business intent finds the right read-only package in its supported edition', () => {
  const flagship = new Set(cache.forEdition('旗舰版').map(p => p.id));
  assert.deepEqual(cache.forEdition('高级版').filter(p => flagship.has(p.id)).map(p => p.id), []);
  for (const [goal, id] of [['核对费用草稿字段', draftId], ['对照单据中英文标签', labelsId],
    ['核对审批流转记录', 'approval-history-nodes'], ['核对报销单表头总金额', 'bill-detail-header-amount']]) {
    const matches = cache.match({ edition: '旗舰版', goal });
    assert.deepEqual(matches.map(p => p.id), [id]);
    assert.equal(matches[0].purpose, 'observe');
    assert.ok(!cache.match({ edition: '高级版', goal }).some(p => p.id === id));
  }
  assert.ok(!cache.match({ edition: '旗舰版', goal: '只查设计器入口' }).some(p => [draftId, labelsId].includes(p.id)));
});

test('draft readback selects the requested row and distinguishes absent fields from saved values', async () => {
  const probe = execution(draftId);
  const input = { source: 'draftList', id: 'draft-B', code: 'example', billnum: 'expense', templateId: 'form',
    serviceCode: 'expenses', orgId: 'org', stranstype: 'travel', sbillno: 'example-list',
    expected: { approved: false, amount: 0, note: null } };
  const header = { code: 'example', tplidForDraft: 'form', approved: false, amount: 0, note: null };
  const rows = [{ id: 'draft-A', headcontext: '{}' }, { id: 'draft-B', headcontext: JSON.stringify(header) }];
  const page = pageWith({ fetch(url, opts) {
    assert.equal(url.split('?')[0], '/yonbip-fi-expsrbsm/billtempdata/list');
    assert.equal(opts.method, 'POST');
    return { ok: true, json: () => ({ code: 200, data: { recordList: rows } }) };
  } });
  assert.equal((await probe(null, page, input)).matches, true);
  const missing = await probe(null, page, { ...input, expected: { absent: null } });
  assert.equal(missing.matches, false);
  assert.equal(missing.fields.absent.observed, false);
  await assert.rejects(probe(null, page, { ...input, templateId: 'other' }), /mismatch/);
  await assert.rejects(probe(null, page, { ...input, id: 'missing' }), /not uniquely found/);
});

test('only the identified unsubmitted bill can supply draft evidence', async () => {
  const probe = execution(draftId);
  const input = { source: 'billDetail', id: 'B', code: 'example', billnum: 'expense', templateId: 'form',
    serviceCode: 'expenses', expected: { note: 'expected' } };
  const detail = { id: 'B', code: 'example', itplid: 'form', verifystate: 0, note: 'expected' };
  const page = pageWith({ fetch(url, opts) {
    assert.equal(url.split('?')[0], '/yonbip-fi-expsrbsm/bill/detail');
    assert.equal(opts.method || 'GET', 'GET');
    return { ok: true, json: () => ({ code: 200, data: detail }) };
  } });
  assert.equal((await probe(null, page, input)).matches, true);
  detail.verifystate = 1;
  await assert.rejects(probe(null, page, input), /unsubmitted/);
});

test('language labels must be unique, match each expectation and belong to the same voucher', async () => {
  function view(locale, id, texts) {
    return pageWith({ location: { href: 'https://example.invalid/meta/voucher/sample/' + id + '?locale=' + locale },
      document: { querySelectorAll(selector) {
        assert.equal(selector, 'label[langid]');
        return texts.map(innerText => ({ innerText, getAttribute: () => 'field', getClientRects: () => [1] }));
      } }, getComputedStyle: () => ({ visibility: 'visible' }) });
  }
  const probe = execution(labelsId);
  const input = { enPage: 'en', zhPage: 'zh', billnum: 'sample', id: 'B',
    expected: { field: { en_US: 'Purpose', zh_CN: '用途' } } };
  const tabs = { en: view('en_US', 'B', ['Purpose']), zh: view('zh_CN', 'B', ['用途']) };
  const run = () => probe({ page: name => tabs[name] }, null, input);
  assert.equal((await run()).matches, true);
  tabs.en = view('en_US', 'B', ['用途']);
  assert.equal((await run()).matches, false);
  tabs.en = view('en_US', 'B', ['Purpose', 'Purpose']);
  assert.equal((await run()).fields.field.observed, false);
  tabs.en = view('en_US', 'A', ['Purpose']);
  await assert.rejects(run(), /same voucher/);
});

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
