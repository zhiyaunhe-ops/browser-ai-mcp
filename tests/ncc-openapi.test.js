'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createService } = require('../src/service');
const { registerOpenApi, catalogFor, findApis, queryApi } = require('../src/ncc-openapi');

const origin = 'https://erp.example.test:8443';
const apis = [
  { code: '01', name: '应付单查询', uri: '/nccloud/api/arap/payablebill/query', method: 'POST',
    fields: [{ name: 'pk_org' }], fieldSource: 'platform-doc' },
  { code: '02', name: '客户', method: 'POST', uri: '/nccloud/api/uapbd/customermanage/querycustomerinfo/queryCustomerBaseInfo' },
  { code: '03', name: '供应商', method: 'POST', uri: '/nccloud/api/uapbd/supplierquery/supplierbaseinfo/supplierbaseinfoquery' }
];
const catalog = { origin, apis, total: apis.length, application: 'QUERY_ONLY', active: true };

function fixture(t, send) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncc-query-test-'));
  const service = createService({ dataDir, egoAdapter: {
    run: assert.fail, recover: assert.fail, finish: assert.fail
  } });
  t.after(() => {
    service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const file = path.join(dataDir, 'ncc-openapi', encodeURIComponent(origin) + '.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(catalog));
  const { runId } = service.begin({ requestId: 'start', goal: '查应付单', domain_tag: '高级版',
    url: origin + '/yonbip/', criteria: [{ id: 'result', path: 'count', equals: 2 }] });
  const operations = new Map();
  registerOpenApi(operations, service, send);
  const call = async (name, args) => {
    const op = operations.get('ncc_api_' + name);
    return op.method(op.schema.parse({ runId, ...args }));
  };
  return { service, dataDir, file, runId, call };
}

test('discovery uses only the exact site grant; no custom URL, method, app or ambiguous codes', async t => {
  const { call, file, dataDir } = fixture(t, assert.fail);
  const found = await call('find', { module: 'ARAP', keyword: '应付' });
  assert.equal(found.matched, 1);
  assert.equal(found.items[0].code, '01');
  assert.equal(found.parameters[0].name, 'pk_org');
  assert.equal((await call('find', { limit: 2 })).nextOffset, 2);
  assert.throws(() => catalogFor(dataDir, new URL(origin).hostname), { code: 'NCC_API_UNBOUND' });
  for (const key of ['origin', 'app', 'uri', 'method', 'credentials']) {
    await assert.rejects(call('query', { code: '01', data: {}, [key]: 'external' }), /unrecognized_keys/);
  }
  await assert.rejects(call('query', { code: '04', data: {} }), { code: 'NCC_API_NOT_GRANTED' });
  for (const patch of [{ active: false }, { origin: 'https://elsewhere.test' }, { total: 4 },
    { apis: [apis[0], apis[0], apis[2]] },
    { apis: [{ ...apis[0], uri: '/nccloud/api/../other' }, ...apis.slice(1)] }]) {
    fs.writeFileSync(file, JSON.stringify({ ...catalog, ...patch }));
    assert.throws(() => catalogFor(dataDir, origin), { code: 'NCC_API_INVALID_CATALOG' });
  }
});

test('a signed business read has durable observations, no browser or raw unselected rows, one call per key', async t => {
  const sent = [];
  const { service, runId, call } = fixture(t, async request => {
    sent.push(request);
    return { ok: true, data: [{ billno: 'A', excluded: 'not-in-receipt' }, { billno: 'B' }] };
  });
  const args = { requestId: 'read-1', organization: 'A', kind: 'ap', from: '2026-01-01',
    through: '2026-01-31', select: ['billno'], limit: 1 };
  const receipt = await call('bills', args);
  assert.ok(receipt.observationId);
  assert.deepEqual(receipt.result.rows, [{ billno: 'A' }]);
  assert.equal(receipt.result.nextOffset, 1);
  assert.equal((await call('bills', args)).executionId, receipt.executionId);
  await assert.rejects(call('bills', { ...args, organization: 'B' }), { code: 'REQUEST_CONFLICT' });
  assert.deepEqual(sent, [{ origin, app: catalog.application, uri: apis[0].uri,
    data: { pk_org: 'A', billdate: '2026-01-01,2026-01-31' } }]);
  const saved = await service.get({ runId, executionId: receipt.executionId, view: 'status' });
  const file = saved.executions[0].resultArtifact;
  const artifact = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(artifact.executionId, receipt.executionId);
  assert.equal(artifact.runId, runId);
  assert.deepEqual(artifact.result, receipt.result);
  assert.doesNotMatch(JSON.stringify(artifact), /not-in-receipt|billdate|pk_org/);
  assert.doesNotMatch(JSON.stringify(saved), /not-in-receipt/);
  const next = await call('bills', { ...args, requestId: 'read-2', offset: 1 });
  assert.equal(sent.length, 2);
  assert.equal(next.result.rows[0].billno, 'B');
  assert.equal(service.run(runId).spaceId, null);
  const done = await service.finish({ runId, requestId: 'done', outcome: 'succeeded',
    verification: [{ criterionId: 'result', observationId: next.observationId }] });
  assert.equal(done.state, 'completed');
  assert.equal(done.cleanup.state, 'not_needed');
});

test('master data scopes match the UI and empty pagination cannot hide live rows', async t => {
  const requests = [];
  const { call } = fixture(t, async request => {
    requests.push(request);
    return { ok: true, data: [{ code: 'A' }, { code: 'B' }],
      pagination: request.uri === apis[1].uri ? { total: 0 } : { total: 502, pageIndex: 1 } };
  });
  const customer = await call('partners', { kind: 'customer', organization: 'HQ', select: ['code'] });
  assert.equal(customer.result.count, 2);
  assert.equal(customer.result.paginationIgnored, true);
  assert.equal(customer.result.pagination, undefined);
  assert.deepEqual(requests[0].data.ufinterface.data, { pk_org: ['HQ'], enablestate: '2' });
  await assert.rejects(call('partners', { kind: 'customer', pageIndex: 1 }), { code: 'INVALID_ARGUMENT' });
  const supplier = await call('partners', { kind: 'supplier', pageIndex: 1, includeDisabled: true, limit: 0 });
  assert.deepEqual(requests[1].data.ufinterface, { sender: 'default', data: {}, pageInfo: { pageIndex: '1', pageSize: '500' } });
  assert.equal(supplier.result.pagination.total, 502);
  assert.deepEqual(supplier.result.columns, ['code']);
  assert.deepEqual(supplier.result.rows, []);
});

test('query rejection is a stopped failure, not a successful observation or an automatic retry', async t => {
  const { call, service, runId } = fixture(t, async () =>
    ({ ok: false, code: 'NCC_API_REJECTED', stage: 'query', reason: 'access', message: 'redact-me' }));
  const receipt = await call('query', { code: '01', data: {} });
  assert.equal(receipt.state, 'failed');
  assert.equal(receipt.observationId, undefined);
  assert.doesNotMatch(JSON.stringify(receipt), /redact-me/);
  assert.equal(service.executions(runId).length, 1);
  assert.equal(service.executions(runId)[0].executionStopped, true);
  await assert.rejects(service.browserRun({ runId, purpose: 'execute', businessTool: 'ncc_api_query' },
    { read: assert.fail }), { code: 'INVALID_ARGUMENT' });
});

test('nested arrays, optional grouping and unknown fields preserve the response scope', async () => {
  const query = args => queryApi(catalog, apis[0], { data: {}, rowsAt: 'items', ...args },
    async () => ({ ok: true, data: { items: [{ org: { code: 'A' } }, { org: { code: 'A' } }] } }));
  assert.deepEqual((await query({ groupBy: 'org.code' })).rows, [{ value: 'A', count: 2 }]);
  assert.deepEqual((await query({ select: ['org.code'], limit: 1 })).rows, [{ 'org.code': 'A' }]);
  await assert.rejects(query({ rowsAt: 'absent' }), { code: 'NCC_API_ROWS_NOT_FOUND' });
  await assert.rejects(query({ select: ['absent'] }), { code: 'NCC_API_FIELD_NOT_FOUND' });
});

test('an FX transport error suggests the corresponding web query but never launches it', async () => {
  const fx = { uri: '/nccloud/api/arap/recagiotage/detailquery', code: 'fx', name: '应收汇兑损益明细查询' };
  const item = findApis({ apis: [fx] }, { keyword: '汇兑' }).items[0];
  assert.deepEqual(item.web, { operation: 'ncc_fx_query', side: 'ar', view: 'detail' });
  await assert.rejects(queryApi(catalog, fx, { data: {} }, async () =>
    ({ ok: false, code: 'NCC_API_REJECTED', platformCode: 'HTTP_500' })), /ncc_fx_query/);
});
