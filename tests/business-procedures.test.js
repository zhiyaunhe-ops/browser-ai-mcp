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
  for (const [goal, id] of [['核对费用草稿字段', draftId], ['对照单据中英文标签', labelsId]]) {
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
