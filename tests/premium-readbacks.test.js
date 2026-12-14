'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ScriptCache } = require('../src/script-cache');
const { resolve } = require('node:path');

const probePromise = import('../procedures/premium-readbacks/probe.mjs').then(module => module.probe);

function pageFor(evaluate) {
  const calls = [];
  return {
    calls,
    async url() { return 'https://example.test/nccloud/resources/workbench/public/common/main/index.html#/ifr?page=fixture'; },
    async goto(url, options) { calls.push({ url, options }); },
    async evaluate(fn, arg) { calls.push({ arg }); return evaluate(arg, fn); }
  };
}

const checks = [{ selector: '.company', equals: 'Example Ltd' }];
const table = { rowSelector: '.row', totalSelector: '.total',
  columns: { code: '.code', name: '.name', accountCode: '.account', currency: '.currency', subaccountCode: '.subaccount' }, checks };
const arapTable = { rowSelector: '.row', totalSelector: '.total', frameSelector: '#mainiframe', checks,
  columns: { code: '.code', currency: '.currency', localAmount: '.local-amount' } };

test('workbench opens the requested node and confirms its marker in the same-origin iframe', async () => {
  let readyCalls = 0;
  const page = pageFor(arg => { readyCalls++; assert.equal(arg.hash, '#/ifr?page=fixture'); return true; });
  const probe = await probePromise;
  const result = await probe({ page, input: { action: 'workbench', nodeKey: 'fixture', marker: 'h1' } });
  assert.deepEqual(result, { ok: true, nodeKey: 'fixture' });
  assert.equal(readyCalls, 1);
  assert.equal(page.calls.filter(call => call.url).length, 0, 'current node should not be navigated again');
});

test('opening totals sums only terminal rows using exact cents and reports differences', async () => {
  const page = pageFor(arg => arg.query ? { data: { initvos: [
    { endflag: { value: 'N' }, localdebitamount: { value: '100.00' }, localcreditamount: { value: '0' } },
    { endflag: { value: 'Y' }, localdebitamount: { value: '10.10' }, localcreditamount: { value: '9.85' } },
    { endflag: { value: 'Y' }, localdebitamount: { value: '0' }, localcreditamount: { value: '0.25' } }
  ] } } : true);
  const probe = await probePromise;
  const result = await probe({ page, input: { action: 'openingTotals', bookId: 'BOOK-1', year: 2026, period: 1, currencyId: 'CNY' } });
  assert.deepEqual(result, { ok: true, leaves: 2, debit: 10.1, credit: 10.1, amountDiff: 0 });
});

test('opening totals rejects absent or malformed evidence and flags a valid imbalance', async () => {
  const probe = await probePromise;
  const malformed = pageFor(arg => arg.query ? { data: { initvos: [] } } : true);
  await assert.rejects(probe({ page: malformed, input: { action: 'openingTotals', bookId: 'B', year: 2026, period: 1, currencyId: 'CNY' } }), /末级科目/);
  const mismatch = pageFor(arg => arg.query ? { data: { initvos: [
    { endflag: { value: 'Y' }, localdebitamount: { value: '1.00' }, localcreditamount: { value: '0.99' } }
  ] } } : true);
  assert.deepEqual(await probe({ page: mismatch, input: { action: 'openingTotals', bookId: 'B', year: 2026, period: 1, currencyId: 'CNY' } }),
    { ok: false, leaves: 1, debit: 1, credit: 0.99, amountDiff: 0.01 });
});

test('AR/AP opening readback scopes to the selected module and sums signed local amounts exactly', async () => {
  const probe = await probePromise;
  const page = pageFor(arg => {
    assert.equal(arg.modulePath, '/nccloud/resources/arap/payablebill/');
    return { context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 2,
      rows: [{ code: 'AP-1', currency: 'USD', localAmount: '-10.01' },
        { code: 'AP-2', currency: 'CNY', localAmount: '2.51' }] };
  });
  const result = await probe({ page, input: { action: 'arapOpening', side: 'ap', table: arapTable } });
  assert.deepEqual(result, { ok: true, side: 'ap', count: 2, localAmount: -7.5, currencies: ['CNY', 'USD'] });

  const arPage = pageFor(arg => {
    assert.equal(arg.modulePath, '/nccloud/resources/arap/receivablebill/');
    return { context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 1,
      rows: [{ code: 'AR-1', currency: 'CNY', localAmount: '0.10' }] };
  });
  assert.deepEqual(await probe({ page: arPage, input: { action: 'arapOpening', side: 'ar', table: arapTable } }),
    { ok: true, side: 'ar', count: 1, localAmount: 0.1, currencies: ['CNY'] });
});

test('AR/AP opening readback refuses duplicates, wrong modules and incomplete totals', async () => {
  const probe = await probePromise;
  const duplicatePage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 2,
    rows: [{ code: 'AP-1', currency: 'CNY', localAmount: '10.00' }, { code: 'AP-1', currency: 'USD', localAmount: '5.00' }] }));
  assert.deepEqual(await probe({ page: duplicatePage, input: { action: 'arapOpening', side: 'ap', table: arapTable } }),
    { ok: false, side: 'ap', reason: 'duplicate_code', code: 'AP-1' });

  const incompletePage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 3,
    rows: [{ code: 'AR-1', currency: 'CNY', localAmount: '99.99' }, { code: 'AR-2', currency: 'CNY', localAmount: '0.01' }] }));
  const incomplete = await probe({ page: incompletePage, input: { action: 'arapOpening', side: 'ar', table: arapTable } });
  assert.deepEqual(incomplete, { ok: false, side: 'ar', reason: 'incomplete_rows', total: 3, rowCount: 2 });
  assert.equal(Object.hasOwn(incomplete, 'localAmount'), false, 'partial visible rows must not be reported as a total');

  const wrongModulePage = pageFor(() => ({ wrongModule: true }));
  assert.deepEqual(await probe({ page: wrongModulePage, input: { action: 'arapOpening', side: 'ap', table: arapTable } }),
    { ok: false, side: 'ap', reason: 'wrong_module' });
});

test('bank account readback distinguishes context mismatches and validates unique subaccounts', async () => {
  const probe = await probePromise;
  const mismatchPage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Other Ltd' }] }));
  assert.deepEqual(await probe({ page: mismatchPage, input: { action: 'bankAccounts', table, expectedCount: 2 } }),
    { ok: false, reason: 'context_mismatch', context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Other Ltd' }] });

  const validPage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 1,
    rows: [{ accountCode: '1001', currency: 'CNY', subaccountCode: '1001-01' }] }));
  const result = await probe({ page: validPage, input: { action: 'bankAccounts', table,
    subaccounts: [{ accountCode: '1001', currency: 'CNY' }] } });
  assert.equal(result.ok, true);
  assert.equal(result.items[0].matches[0].subaccountCode, '1001-01');

  const partialPage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 42,
    rows: Array.from({ length: 24 }, (_, index) => ({ accountCode: `A${index}`, currency: 'CNY', subaccountCode: '' })) }));
  assert.deepEqual(await probe({ page: partialPage, input: { action: 'bankAccounts', table, expectedCount: 42 } }),
    { ok: true, enabledCount: 42, visibleRows: 24 });
});

test('master records and import readback require complete, unique target rows', async () => {
  const probe = await probePromise;
  const recordsPage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 2,
    rows: [{ code: 'C1', name: 'North' }, { code: 'C2', name: 'South' }] }));
  const records = await probe({ page: recordsPage, input: { action: 'masterRecords', table, expectedNames: ['North', 'South'] } });
  assert.equal(records.ok, true);
  assert.equal(records.items.length, 2);

  const incompletePage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 2,
    rows: [{ code: 'ITEM-1' }] }));
  const incomplete = await probe({ page: incompletePage, input: { action: 'importReadback', table,
    job: { id: 'JOB-7', status: 'completed', succeeded: 1, failed: 0 }, expectedJobId: 'JOB-7', expectedCodes: ['ITEM-1'] } });
  assert.deepEqual(incomplete, { ok: false, reason: 'incomplete_rows', total: 2, rowCount: 1, jobId: 'JOB-7', jobSource: 'supplied_receipt' });

  const changedTable = { ...table, columns: { ...table.columns, name: '.name' } };
  const changedPage = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: 1,
    rows: [{ code: 'ITEM-1', name: 'Old description' }] }));
  const changed = await probe({ page: changedPage, input: { action: 'importReadback', table: changedTable,
    job: { id: 'JOB-8', status: 'completed', succeeded: 1, failed: 0 }, expectedJobId: 'JOB-8',
    expectedCodes: ['ITEM-1'], expectedRows: { 'ITEM-1': { name: 'New description' } } } });
  assert.equal(changed.ok, false, 'an existing code with unchanged fields must not certify the imported values');
  assert.deepEqual(changed.discrepancies, [{ code: 'ITEM-1', field: 'name', expected: 'New description', actual: 'Old description' }]);
});

test('runtime fields are exact-only and return a failed comparison as evidence', async () => {
  const probe = await probePromise;
  const page = pageFor(arg => {
    assert.deepEqual(arg.checks.map(check => check.selector), ['.company', '#status']);
    return [
      { selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' },
      { selector: '#status', expected: 'Enabled', actual: 'Disabled' }
    ];
  });
  const result = await probe({ page, input: { action: 'runtimeFields', nodeKey: 'fixture', checks,
    fields: [{ selector: '#status', equals: 'Enabled' }] } });
  assert.equal(result.ok, false);
  assert.equal(result.fields[0].actual, 'Disabled');

  const editablePage = pageFor(() => [
    { selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' },
    { selector: '#amount', expected: '', actual: '', expectedEditable: true, actualEditable: false }
  ]);
  const editable = await probe({ page: editablePage, input: { action: 'runtimeFields', nodeKey: 'fixture', checks,
    fields: [{ selector: '#amount', equals: '', editable: true }] } });
  assert.equal(editable.ok, false);
  assert.equal(editable.fields[0].actualEditable, false);
});

test('malformed or absent readback evidence rejects instead of certifying success', async () => {
  const probe = await probePromise;
  const page = pageFor(() => ({ context: [{ selector: '.company', expected: 'Example Ltd', actual: 'Example Ltd' }], total: null, rows: [] }));
  await assert.rejects(probe({ page, input: { action: 'bankAccounts', table, expectedCount: 0 } }), /Invalid result total/);
  await assert.rejects(probe({ page, input: { action: 'masterRecords', table, expectedNames: [] } }), /must not be empty/);
  await assert.rejects(probe({ page, input: { action: 'importReadback', table,
    job: { id: 'JOB-7', status: 'completed', succeeded: 1, failed: 0 }, expectedJobId: 'JOB-7', expectedCodes: ['ITEM-1'] } }), /Invalid result total/);
});

test('ScriptCache discovers only the advanced-edition procedure and injects its same source', async () => {
  const cache = new ScriptCache({ proceduresDir: resolve(__dirname, '../procedures') });
  const matches = cache.match({ edition: '高级版', goal: '高级版工作台总账期初回读核对' });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'premium-readbacks');
  assert.equal(cache.match({ edition: 'yonbip-premium', goal: '高级版工作台总账期初回读核对' }).length, 1);
  assert.equal(cache.match({ edition: '旗舰版', goal: '高级版工作台总账期初回读核对' }).length, 0);

  const code = cache.code('premium-readbacks', matches[0].version, matches[0].digest);
  assert.match(code, /openingTotals/);
  assert.match(code, /总账期初科目行/);
  assert.match(code, /async function probe/);
  assert.match(code, /return await probe\(\{ task, page, input \}\)/);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('task', 'page', 'input', code);
  const injected = await execute({}, pageFor(() => true), { action: 'workbench', nodeKey: 'fixture', marker: 'h1' });
  assert.deepEqual(injected, { ok: true, nodeKey: 'fixture' });
});
