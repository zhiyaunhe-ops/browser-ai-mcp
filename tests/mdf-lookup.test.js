'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { lookupView, stateKeys, queryReceipt } = require('../src/mdf-lookup');

function sample() {
  const execution = { mdfLookup: true, runId: 'r', executionId: 'e', sequence: 1, state: 'succeeded',
    args: { serviceCode: 's', billCode: '0007', headerFields: ['nsummny', 'optional'], gridField: 'lines' } };
  const run = { sequence: 1, state: 'active', criteria: [] };
  const result = { ok: true, code: '0007', mdf: { available: true, service: 's', template: 't',
    statusText: 'Draft', mode: 'browse', rowCount: 0, fields: {
      code: { value: '0007', display: '0007' }, vouchdate: { display: '2026-12-16' },
      nsummny: { value: 0, display: '0.00', required: false, rendered: true, caption: 'Amount' },
      optional: { rendered: false, required: false, caption: 'Other' }
    } } };
  return { execution, run, result, read: () => lookupView(execution, run, result).lookup };
}

test('current lookup versus formal acceptance, stale observation and pending result', () => {
  const { execution, run, read } = sample();
  assert.equal(read().nextAction, 'answer');
  assert.deepEqual(read().notRendered, ['optional']);
  assert.equal(read().verified.amount, '0.00');
  run.criteria.push({ id: 'verify' });
  assert.equal(read().nextAction, 'observe');
  run.sequence++;
  assert.equal(read(), undefined);
  run.sequence--;
  execution.state = 'running';
  assert.equal(read().arguments.executionId, 'e');
  execution.state = 'outcome_unknown';
  assert.equal(read(), undefined);
});

test('mismatch, unknown state, hidden amount and missing evidence never signal completion', () => {
  for (const change of [
    m => { m.fields.code.display = '7'; }, m => { m.service = 'other'; },
    m => { m.fields.optional.required = null; }, m => { m.fields.optional.ambiguous = true; },
    m => { m.fields.nsummny.rendered = false; }, m => { delete m.statusText; },
    m => { delete m.fields.optional; }, m => { delete m.rowCount; }
  ]) {
    const { read, result } = sample();
    change(result.mdf);
    assert.equal(read().goalSatisfied, false);
    assert.ok(read().missing.length);
  }
});

test('does not replay a click or certify a truncated result', () => {
  const { read, result } = sample();
  Object.assign(result, { ok: false, error: 'detail_not_confirmed' });
  assert.match(read().guidance, /不重复点击/);
  result.truncated = true;
  assert.deepEqual(read().missing, ['result']);
});

test('an omitted control identifier cannot be declared complete from other fields', () => {
  const { execution, result, read } = sample();
  execution.args.stateKeys = stateKeys('p1 查单 ABC0001 只查字段 doc__ORG_A、doc__ORG_A 标签');
  assert.deepEqual(read().missing, ['doc__ORG_A']);
  result.mdf.fields.doc__ORG_A = { caption: 'Org', required: false, rendered: true, stateOnly: true };
  assert.equal(read().nextAction, 'answer');
});

test('a lookup without field keys verifies identity only', () => {
  const { read, execution } = sample();
  execution.args.headerFields = [];
  assert.equal(read().scope, 'document_identity');
  assert.equal(read().nextAction, 'compare_fields');
});

test('employee query receipt requires and includes the checked workbench for the actual service', () => {
  const { execution, result, read, run } = sample();
  execution.executionStopped = true;
  execution.args.employee = { tenantId: 'tenant' };
  assert.deepEqual(read().missing, ['workbench']);
  result.workbench = { tenantId: 'tenant', admin: false, serviceCode: 'other' };
  assert.equal(read().goalSatisfied, false);
  result.workbench.serviceCode = 's';
  const view = { ...execution, result, lookup: read() };
  assert.deepEqual(queryReceipt(run, [execution], view).workbench, result.workbench);
  result.workbench.admin = true;
  assert.equal(read().goalSatisfied, false);
});

test('a failed read needs a subsequent observation; an unknown or write cannot be covered', () => {
  const { execution, run, result, read } = sample();
  execution.executionStopped = true;
  const view = { ...execution, result, lookup: read() };
  const failed = { purpose: 'observe', state: 'failed', executionStopped: true };
  const ok = { ...failed, state: 'succeeded' };
  assert.equal(queryReceipt(run, [failed, execution], view), undefined);
  assert.equal(queryReceipt(run, [failed, ok, execution], view).state, 'answered');
  for (const change of [{ state: 'outcome_unknown' }, { executionStopped: false }, { purpose: 'execute' }]) {
    assert.equal(queryReceipt(run, [{ ...failed, ...change }, ok, execution], view), undefined);
  }
});

test('only a unique readable label covers a display request; gaps cannot satisfy acceptance', () => {
  const { execution, result, run, read } = sample();
  execution.args.headerFields = [];
  execution.args.headerLabels = ['Total', 'Unit'];
  result.mdf.labelMatches = { Total: { status: 'matched', key: 'nsummny' } };
  assert.equal(read().nextAction, 'check_missing');
  for (const status of ['hidden', 'not_visible', 'ambiguous', 'unavailable', 'unreadable']) {
    result.mdf.labelMatches.Unit = { status };
    assert.equal(read().goalSatisfied, false);
    assert.deepEqual(read().missing, ['Unit']);
    const conclusive = ['hidden', 'not_visible', 'ambiguous'].includes(status);
    assert.equal(read().nextAction, conclusive ? 'report_gap' : 'check_missing');
  }
  result.mdf.labelMatches.Unit = { status: 'ambiguous', keys: ['a', 'b'] };
  run.criteria.push({ id: 'verify' });
  assert.equal(read().nextAction, 'check_missing');
  execution.args.headerLabels = ['Total'];
  assert.equal(read().nextAction, 'observe');
  run.criteria = [];
  assert.equal(read().nextAction, 'answer');
  delete result.mdf.fields.nsummny.display;
  assert.equal(read().goalSatisfied, false);
});
