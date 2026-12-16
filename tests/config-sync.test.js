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
  const shape = { runId: z.string(), targetTenantId: z.literal('tenant').optional() };
  catalog.add('yonbuilder_cli', '', { ...shape, argv: z.array(z.string()), entry: z.literal('bip-cli') }, ({ argv, targetTenantId }) => {
    if (argv.includes('--help')) return state.batch ? 'MCP visibility batch v1' : 'set-prop';
    assert.equal(targetTenantId, 'tenant');
    if (argv.includes('--field-batch')) return state.batch(argv);
    assert.deepEqual(argv.slice(-2), ['--session-id', 's1']);
    const base = { tplId: 't', billNo: 'b', microserviceCode: 'm' };
    if (argv[2] === 'list-field-order') {
      state.exports = (state.exports || 0) + 1;
      const file = argv[argv.indexOf('--output') + 1];
      fs.writeFileSync(file, JSON.stringify(state.controls()));
      state.exportFile = file;
      return base;
    }
    if (argv[2] === 'fields' && state.rows) {
      (state.calls ||= []).push(argv);
      return { ...base, count: state.rows.length, fields: state.rows };
    }
    if (argv[2] === 'fields') return { ...base, count: 2, fields: [{ fieldName: 'vdef1' }, { fieldName: 'memo' }] };
    if (argv[2] === 'script-get') return { data: { id: '42', fileContent: 'old()', type: 'billFront',
      runType: 'front', scriptVersion: 3, uneditable: false } };
    if (argv[2] === 'list') return { total: 0, recordList: [] };
    if (argv[2] === 'save') {
      assert(!argv.includes('--yes'));
      return { mode: 'preview (dry-run)', data: { code: 'Choices', enumItems: 1 } };
    }
    assert(argv.includes('--dry-run'));
    if (state.preview) return state.preview(argv[argv.indexOf('--field') + 1], base);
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

test('selected controls share a read, ignore other entities and surface ambiguity', async t => {
  const s = setup(t);
  const row = { fieldName: 'h.one', dataSource: 'hdr', visible: false, required: true };
  s.rows = [row, { ...row, dataSource: 'lines' }, { ...row, fieldName: 'h.oneMore' },
    { ...row, fieldName: 'h.two' }, { ...row, fieldName: 'h.two' }];
  const select = { dataSource: 'hdr', fields: ['h.one','h.two','h.three'], expected: { visible: false, required: false } };
  const result = await s.call('snapshot', { ...scope, ...target, select });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0][s.calls[0].indexOf('--field') + 1], 'h.');
  assert.deepEqual(result.fields.map(f => f.status), ['different','ambiguous','missing']);
  assert.deepEqual(result.fields[0].differences, ['required']);
  select.fields = ['h.one','memo'];
  select.expected = { visible: false };
  assert.equal((await s.call('snapshot', { ...scope, ...target, select })).matched, 1);
  assert(!s.calls[1].includes('--field'));
  assert.equal(s.writes, 0);
});

const same = ['a','b'].map(field => ({ ...change, field, designId: 'id_' + field, value: false }));
const controls = () => ({ g: same.map(c => ({ iTplId: c.template, iBillTplGroupId: c.group,
  id: c.field, designId: c.designId, cFieldName: c.field, bShowIt: false })) });

test('no-op batch rechecks once and never writes', async t => {
  const s = setup(t);
  s.controls = controls;
  const result = await s.call('apply', { ...batch, changes: same });
  assert.deepEqual(result.results.map(r => r.state), ['unchanged','unchanged']);
  assert.equal(s.exports, 2);
  assert.equal(s.writes, 0);
  assert(!fs.existsSync(s.exportFile));
});

test('a real write invalidates grouped checks before the next field', async t => {
  const s = setup(t);
  s.controls = () => {
    const data = controls();
    if (s.writes) data.g[1].designId = 'changed';
    return data;
  };
  const result = await s.call('apply', { ...batch, changes: [same[0],change,same[1]] });
  assert.deepEqual(result.results.map(r => r.state), ['unchanged','verified','conflict']);
  assert.equal(s.exports, 3);
  assert.equal(s.writes, 1);
});

test('incomplete grouped preflight stops before a write', async t => {
  const s = setup(t);
  s.controls = () => ({});
  await assert.rejects(s.call('apply', { ...batch, changes: [change,...same] }), /Incomplete control export/);
  assert.equal(s.writes, 0);
  assert(!fs.existsSync(s.exportFile));
});

test('changed field previews are bounded, ordered, and fully settled on conflict', async t => {
  const s = setup(t);
  let active = 0, peak = 0, calls = 0;
  s.preview = async (field, base) => {
    peak = Math.max(peak, ++active);
    calls++;
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (field === 'stale') throw new Error('stale control');
    return { ...base, dryRun: true, field, prop: change.property,
      results: [{ groupId: 'g', designId: 'd', status: 'changed', oldValue: false, newValue: true }] };
  };
  const changes = Array.from({ length: 6 }, (_, i) => ({ ...change, field: 'f' + i }));
  const preview = await s.call('preview', { ...batch, changes });
  assert.deepEqual(preview.map(r => r.key), changes.map(c => 't/g/' + c.field + '/bShowIt'));
  assert.equal(peak, 4);
  changes[0].field = 'stale';
  await assert.rejects(s.call('apply', { ...batch, changes }), /stale control/);
  assert.equal(calls, 10);
  assert.equal(active, 0);
  assert.equal(s.writes, 0);
});

const { visibilityBatch } = require('../scripts/patch-cli-visibility-batch');
function installBatch(s) {
  s.values = new Map([['a', false], ['b', false], ['c', true]]);
  s.rounds = [];
  s.batch = argv => {
    const arg = key => argv[argv.indexOf(key) + 1];
    const dryRun = argv.includes('--dry-run');
    s.rounds.push(dryRun ? 'check' : 'save');
    return visibilityBatch({ tplId: 't', groupId: arg('--group-id'), field: arg('--field'),
      fieldBatch: arg('--field-batch'), prop: arg('--prop'), value: 'true', dryRun },
    (field, value) => {
      const oldValue = s.values.get(field);
      const newValue = value === 'true';
      return [{ target: { id: field, cFieldName: field, designId: 'id_' + field, iTplId: 't', iBillTplGroupId: 'g' },
        oldValue, newValue, status: oldValue === newValue ? 'unchanged' : 'changed' }];
    }, updates => {
      s.writes++;
      assert.deepEqual(updates.map(r => r.target.id), ['a','b']);
      for (const row of updates) s.values.set(row.target.id, row.newValue);
      if (s.partial) s.values.set('b', false);
      if (s.fail) throw new Error('lost receipt');
    });
  };
}
const visibility = ['a','b','c'].map(field => ({ ...change, field, designId: 'id_' + field, before: field === 'c' }));
test('one native save, then independent readback including unchanged fields', async t => {
  const s = setup(t);
  installBatch(s);
  const result = await s.call('apply', { ...batch, changes: visibility });
  assert.equal(result.saveRequests, 1);
  assert.deepEqual(s.rounds, ['check','save','check']);
  assert.deepEqual(result.results.map(r => r.state), ['verified','verified','unchanged']);
  assert.equal(s.writes, 1);
});
test('stale second field prevents the whole save', async t => {
  const s = setup(t);
  installBatch(s);
  s.values.set('b', true);
  await assert.rejects(s.call('apply', { ...batch, changes: visibility }), /Control or value changed/);
  assert.equal(s.writes, 0);
});
for (const fault of ['fail','partial']) {
  test('no retry on batch ' + fault, async t => {
    const s = setup(t);
    installBatch(s);
    s[fault] = true;
    const result = await s.call('apply', { ...batch, changes: visibility });
    assert.equal(result.complete, false);
    assert(result.results.every(r => r.state === 'needs_verification'));
    assert.equal(s.writes, 1);
  });
}
