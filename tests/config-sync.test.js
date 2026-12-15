'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { z } = require('zod');
const { productCatalog } = require('../src/product-catalog');

const scope = { sessionId: 's1', targetTenantId: 'tenant' };
const target = { microservice: 'm', bill: 'b', template: 't' };
const change = { kind: 'field', ...target, field: 'vdef1', group: 'g', designId: 'd',
  before: false, property: 'bShowIt', value: true };
function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const state = { writes: 0, run: { domain_tag: '超级版和旗舰版', criteria: [] } };
  const catalog = productCatalog(() => {}, { run: () => state.run, store: { directory } }, 'execution');
  const shape = { runId: z.string(), targetTenantId: z.literal('tenant') };
  catalog.add('yonbuilder_cli', '', { ...shape, argv: z.array(z.string()), entry: z.literal('bip-cli') }, ({ argv }) => {
    assert.deepEqual(argv.slice(-2), ['--session-id', 's1']);
    const base = { tplId: 't', billNo: 'b', microserviceCode: 'm' };
    if (argv[2] === 'fields') return { ...base, count: 2, fields: [{ fieldName: 'vdef1' }, { fieldName: 'memo' }] };
    if (argv[2] === 'script-get') return { data: { id: '42', fileContent: 'old()', type: 'billFront',
      runType: 'front', scriptVersion: 3, uneditable: false } };
    if (argv[2] === 'list') return { total: 0, recordList: [] };
    if (argv[2] === 'save') {
      assert(!argv.includes('--yes'));
      return { mode: 'preview (dry-run)', data: { code: 'Choices', enumItems: 1 } };
    }
    assert(argv.includes('--dry-run'));
    return { ...base, dryRun: true, field: 'vdef1', prop: change.property,
      results: [{ groupId: 'g', designId: 'd', status: 'changed', oldValue: false, newValue: true }] };
  });
  catalog.add('yonbuilder_field_set', '', Object.fromEntries(['runId','targetTenantId','sessionId','microservice',
    'bill','template','field','group','property','value','terminal'].map(k => [k,z.string()])), () => {
    state.writes++;
    if (state.fail) throw new Error('lost receipt');
    return { verified: true, value: true };
  });
  state.call = (operation, args) => catalog.read({ runId: 'r', action: 'config_sync', operation, args });
  return state;
}
const batch = { ...scope, requestId: 'batch', changes: [change] };
test('catalog, snapshot and mixed preview are read-only', async t => {
  const s = setup(t);
  assert.deepEqual((await s.call()).operations.map(x => x.operation), ['snapshot','preview','apply']);
  assert.equal((await s.call('snapshot', { ...scope, ...target, udfOnly: true })).count, 1);
  const name = { zh_CN: '类型', en_US: 'Type' };
  const result = await s.call('preview', { ...batch, changes: [change,
    { kind: 'enum', code: 'Choices', name, items: [{ code: 'one', name }] },
    { kind: 'script', id: '42', version: 3, app: 'app', append: 'more()', saveAndEnable: true }] });
  assert.equal(result.length, 3);
  assert.equal(s.writes, 0);
});
test('preflight all targets; reject stale controls and employee runs', async t => {
  const s = setup(t);
  await assert.rejects(s.call('apply', { ...batch, changes: [change, { ...change, designId: 'other' }] }), /mismatch/);
  s.run.browserRole = 'employee';
  await assert.rejects(s.call('apply', batch), /role/);
  assert.equal(s.writes, 0);
});
test('verified writes are journaled once', async t => {
  const s = setup(t);
  assert.equal((await s.call('apply', batch)).complete, true);
  await assert.rejects(s.call('apply', batch), { code: 'EEXIST' });
  assert.equal(s.writes, 1);
});
test('unknown writes are not repeated', async t => {
  const s = setup(t);
  s.fail = true;
  assert.equal((await s.call('apply', batch)).results[0].state, 'needs_verification');
  await assert.rejects(s.call('apply', batch), { code: 'EEXIST' });
  assert.equal(s.writes, 1);
});

test('standalone UDF checks the selected control before writing and verifies the reopened designer', async () => {
  const { updateTemplateField } = require('../src/asp-template');
  const identity = { templateId: 't', fieldId: 'f', field: 'vdef1', fieldScope: 'header' };
  const input = { ...identity, transactionType: 'TR', documentName: 'Travel', changes: { visible: true } };
  const before = { bShowIt: false };
  const steps = [];
  const service = {
    begin: () => ({ runId: 'designer' }),
    finish: () => {},
    browserRun: async ({ requestId, args }) => {
      steps.push(requestId);
      assert.deepEqual(args.desired, { bShowIt: true });
      const matches = requestId === 'verifyModel';
      return { state: 'succeeded', result: { ...identity, matches, values: matches ? args.desired : before } };
    }
  };
  await assert.rejects(updateTemplateField(service, input, { before: {} }), /identity or value changed/);
  assert.deepEqual(steps.splice(0), ['locateModel']);
  assert.equal((await updateTemplateField(service, input, { before })).verified, true);
  assert.deepEqual(steps, ['locateModel', 'updateModel', 'verifyModel']);
});
