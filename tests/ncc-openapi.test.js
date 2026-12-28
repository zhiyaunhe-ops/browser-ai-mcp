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
  assert.equal(receipt.edition, '高级版');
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

test('sparse selection validates across the response but counts only emitted missing paths', async () => {
  const items = [{}, { detail: { qty: null } }, { detail: { qty: 0 }, active: false }];
  const query = args => queryApi(catalog, apis[0],
    { rowsAt: 'items', select: ['detail.qty', 'active'], ...args },
    async () => ({ ok: true, data: { items } }));
  const first = await query({ limit: 2 });
  assert.deepEqual(first.rows, [{ 'detail.qty': null, active: null }, { 'detail.qty': null, active: null }]);
  assert.deepEqual(first.missingCounts, { 'detail.qty': 1, active: 2 });
  const last = await query({ offset: first.nextOffset });
  assert.deepEqual(last.rows, [{ 'detail.qty': 0, active: false }]);
  assert.equal(last.missingCounts, undefined);
  await assert.rejects(query({ select: ['active', 'detail.typo'] }), { code: 'NCC_API_FIELD_NOT_FOUND' });
  await assert.rejects(query({ groupBy: 'active' }), { code: 'NCC_API_FIELD_NOT_FOUND' });
  items.unshift({ active: 'x'.repeat(11960), detail: { qty: 1 } });
  const capped = await query({});
  assert.equal(capped.nextOffset, 1);
  assert.equal(capped.missingCounts, undefined);
});

function withActions(t, send) {
  const base = fixture(t, send);
  const group = ['20 财务', '2008 应付', '200802 应付单'];
  const master = ['10 平台', '1014 档案', '101400 客商'];
  const create = { id: 'a', code: '01', name: '应付单新增', group, kind: 'create',
    method: 'POST', uri: '/nccloud/api/arap/payablebill/insert' };
  const update = { ...create, id: 'u', code: '05', name: '应付单修改', kind: 'update',
    uri: '/nccloud/api/arap/payablebill/update', fieldSource: 'platform-doc' };
  const blocked = { ...create, id: 'd', code: '06', name: '应付单删除', kind: 'delete',
    uri: '/nccloud/api/arap/payablebill/delete' };
  const entries = apis.map((api, i) => ({ ...api, id: 'q' + i, kind: 'query', group: i ? master : group }));
  const index = { origin, active: true, application: 'WRITE_APP', total: 6, granted: 2,
    apis: [...entries, create, update, blocked], grants: [create, update] };
  const directory = path.join(base.dataDir, 'ncc-openapi', 'catalog', encodeURIComponent(origin));
  const params = path.join(directory, 'parameters', 'u.json');
  fs.mkdirSync(path.dirname(params), { recursive: true });
  const install = value => fs.writeFileSync(path.join(directory, 'index.json'), JSON.stringify(value));
  install(index);
  fs.writeFileSync(params, JSON.stringify({ id: update.id, uri: update.uri, root: 'object', containers: ['items[]'],
    fields: [{ name: 'id', required: true }, { name: 'memo', required: false },
      { name: 'item_id', required: true, group: 'items' }] }));
  return { ...base, group, create, update, blocked, index, install, params };
}

test('catalog drills down by business path, lists unbound entries and disambiguates repeated codes', async t => {
  const { call, group, params } = withActions(t, assert.fail);
  const top = await call('catalog', {});
  assert.equal(top.level, 'domain');
  assert.equal(top.registered, 6);
  assert.equal(top.available, 5);
  assert.equal(top.matched, 2);
  let path = [];
  for (const label of group) {
    const match = (await call('catalog', { path })).items[0];
    assert.equal(match.name, label.split(' ')[1]);
    assert.equal(match.available, 3);
    path = match.path;
  }
  assert.deepEqual(path, ['20', '2008', '200802']);
  const entries = await call('catalog', { path, offset: 1, limit: 2 });
  assert.equal(entries.level, 'operation');
  assert.equal(entries.nextOffset, 3);
  assert.deepEqual(entries.items.map(i => i.kind), ['create', 'update']);
  assert.equal((await call('catalog', { path, availableOnly: true })).matched, 3);
  assert.equal((await call('catalog', { path, code: '01' })).matched, 2);
  assert.equal((await call('catalog', { keyword: '应付单', kind: 'update' })).items[0].apiId, 'u');
  assert.equal((await call('describe', { apiId: 'd' })).reason, 'not_granted');
  await assert.rejects(call('catalog', { path: ['10', '2008'] }), { code: 'NCC_API_PATH_NOT_FOUND' });
  await assert.rejects(call('describe', { code: '01' }), { code: 'NCC_API_AMBIGUOUS' });
  const doc = await call('describe', { code: '05', requiredOnly: true });
  assert.equal(doc.operation, 'ncc_api_execute');
  assert.equal(doc.readback[0].apiId, 'q0');
  assert.deepEqual(doc.parameters.map(f => f.name), ['id', 'item_id']);
  assert.equal((await call('describe', { apiId: 'u', section: 'items' })).matched, 1);
  fs.writeFileSync(params, '{}');
  assert.equal((await call('catalog', { kind: 'update' })).matched, 1);
  await assert.rejects(call('describe', { apiId: 'u' }), { code: 'NCC_API_INVALID_CATALOG' });
});

test('metadata links select the assigned discovery route and disambiguate identical paths by id', async t => {
  const sent = [];
  const { call, index, install } = withActions(t, async r => {
    sent.push(r);
    return { ok: true, data: [{ code: '01', name: '应付单新增', pk_api: 'a', apiuri: '/nccloud/api/arap/payablebill/insert' }] };
  });
  const routes = ['getAPICategories', 'getApisById', 'getDetailAPIInfo'].map((method, i) => ({
    id: 'm' + i, code: 'listing-' + i, name: method, uri: '/nccloud/api/opm/category/' + method,
    method: 'POST', kind: 'query', group: ['12 集成', '1200 接口', '120001 目录'], objectId: 'doc'
  }));
  const entries = [...index.apis.map(item => ({ ...item, objectId: 'doc-group' })),
    ...routes, { ...routes[1], id: 'repeated' }];
  install({ ...index, apis: entries, total: entries.length, grants: [...index.grants, ...routes], granted: 5 });
  const top = await call('catalog', {});
  assert.equal(top.metadataQueries[0].args.apiId, 'm0');
  const list = await call('catalog', { path: ['20','2008','200802'] });
  assert.equal(list.metadataQueries.length, 1);
  assert.equal(list.metadataQueries[0].args.apiId, 'm1');
  assert.deepEqual(list.metadataQueries[0].args.data, { pk_api: 'doc-group' });
  const meta = (await call('describe', { apiId: 'a' })).metadataQueries[0];
  assert.equal(meta.args.apiId, 'm2');
  assert.equal(meta.args.rowsAt, 'requestParamters');
  assert.equal(meta.args.data.pk_api, 'a');
  assert.equal(sent.length, 0);
  await call('query', list.metadataQueries[0].args);
  assert.equal(sent[0].app, 'WRITE_APP');
  assert.equal(sent[0].uri, routes[1].uri);
  await assert.rejects(call('query', { apiId: 'repeated', data: {} }), { code: 'NCC_API_NOT_GRANTED' });
  await assert.rejects(call('execute', { apiId: meta.args.apiId, data: meta.args.data,
    requestId: 'do-not-call' }), { code: 'NCC_API_NOT_GRANTED' });
});

test('saved associations route by ID, preferring the dedicated reader on overlap', async t => {
  const sent = [];
  const { call, index, install, create } = withActions(t, async r => {
    sent.push(r);
    return { ok: true, data: [] };
  });
  const extra = { ...index.apis[0], id: 'extra', code: '07', name: '方案查询',
    uri: '/nccloud/api/arap/plan/query' };
  const alias = { ...create, id: 'second' };
  const entries = [...index.apis, extra, alias];
  install({ ...index, apis: entries, total: entries.length, grants: entries, granted: entries.length });
  assert.equal((await call('catalog', {})).available, entries.length);
  assert.equal((await call('describe', { apiId: alias.id })).operation, 'ncc_api_execute');
  await call('query', { apiId: 'q0', data: {} });
  await call('query', { apiId: extra.id, data: {} });
  assert.deepEqual(sent.map(r => r.app), ['QUERY_ONLY', 'WRITE_APP']);
  await assert.rejects(call('execute', { apiId: extra.id, data: { x: 1 }, requestId: 'excluded' }),
    { code: 'NCC_API_NOT_GRANTED' });
});

test('same-route registrations cannot claim incompatible action kinds', async t => {
  const { call, index, install, create } = withActions(t, assert.fail);
  const ambiguous = { ...create, id: 'query_alias', kind: 'query' };
  const entries = [...index.apis, ambiguous];
  install({ ...index, apis: entries, total: entries.length, grants: [create, ambiguous], granted: 2 });
  await assert.rejects(call('query', { apiId: ambiguous.id, data: {} }), { code: 'NCC_API_INVALID_CATALOG' });
  await assert.rejects(call('execute', { apiId: create.id, data: {}, requestId: 'not-sent' }),
    { code: 'NCC_API_INVALID_CATALOG' });
});

test('query and write grants cannot cross; a wrong association or changed site prevents dispatch', async t => {
  const { call, index, install, update, create } = withActions(t, assert.fail);
  const args = { apiId: 'u', data: { name: 'new' }, requestId: 'k' };
  for (const k of ['url', 'uri', 'headers', 'application', 'method', 'code']) {
    await assert.rejects(call('execute', { ...args, [k]: 'outside' }), /unrecognized_keys/);
  }
  await assert.rejects(call('execute', { ...args, requestId: undefined }), /required/i);
  await assert.rejects(call('execute', { ...args, data: [] }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(call('execute', { ...args, useBoundAccount: true,
    data: { ufinterface: { account: 'explicit' } } }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(call('execute', { ...args, data: { items: [{ id: 2 ** 55 }] } }), { code: 'INVALID_ARGUMENT' });
  for (const apiId of ['d', 'q0']) await assert.rejects(call('execute', { ...args, apiId }), { code: 'NCC_API_NOT_GRANTED' });
  await assert.rejects(call('query', args), { code: 'NCC_API_NOT_GRANTED' });
  await assert.rejects(call('query', { ...args, apiId: 'q0', code: '01' }), { code: 'INVALID_ARGUMENT' });
  for (const patch of [{ origin: 'https://other.test' }, { application: catalog.application },
    { grants: [create, { ...update, uri: create.uri }] }, { grants: [update, update] },
    { grants: [create, { ...update, kind: 'query' }] }, { apis: [...index.apis, update], total: 7 }]) {
    install({ ...index, ...patch });
    await assert.rejects(call('execute', args), { code: 'NCC_API_INVALID_CATALOG' });
  }
});

test('a write is sent once, keeps the body out of receipts, and requires a fresh independent observation', async t => {
  const sent = [];
  const { call, runId, service, update, create } = withActions(t, async (request, mode) => {
    sent.push(request);
    return mode === 'execute' ? { ok: true, data: { id: 'A', name: 'private-reply' } }
      : { ok: true, data: [{ id: 'A' }, { id: 'B' }] };
  });
  const before = await call('query', { code: '01', data: {} });
  const args = { requestId: 'new-bill', apiId: 'a', data: { note: 'private-body' } };
  const first = await call('execute', args);
  assert.equal(first.state, 'succeeded');
  assert.equal(first.result.readbackRequired, true);
  assert.deepEqual(first.result.identifiers, [{ id: 'A' }]);
  assert.equal(first.observationId, undefined);
  assert.equal((await call('execute', args)).executionId, first.executionId);
  await assert.rejects(call('execute', { ...args, data: { note: 'other' } }), { code: 'REQUEST_CONFLICT' });
  const other = service.begin({ domain_tag: '高级版', goal: 'second run', url: origin, requestId: 'second' });
  await assert.rejects(call('execute', { ...args, runId: other.runId }), { code: 'REQUEST_CONFLICT' });
  const edited = await call('execute', { ...args, apiId: 'u', requestId: 'edit-bill' });
  assert.equal(edited.result.kind, 'update');
  const finish = observationId => service.finish({ runId, requestId: 'done', outcome: 'succeeded',
    verification: [{ criterionId: 'result', observationId }] });
  await assert.rejects(finish(before.observationId), { code: 'VERIFICATION_REQUIRED' });
  const after = await call('query', { apiId: 'q0', data: {} });
  assert.deepEqual(sent.map(r => r.uri), [apis[0].uri, create.uri, update.uri, apis[0].uri]);
  assert.deepEqual(sent.map(r => r.app), ['QUERY_ONLY', 'WRITE_APP', 'WRITE_APP', 'QUERY_ONLY']);
  assert.doesNotMatch(JSON.stringify(service.executions(runId)), /private-reply|private-body/);
  assert.equal(service.run(runId).spaceId, null);
  assert.deepEqual(service.gaps(runId), []);
  assert.equal((await finish(after.observationId)).state, 'completed');
});

test('interrupted writes block new mutations until a later read resolves them; rejection is definitive', async t => {
  let count = 0;
  const { call, service, runId } = withActions(t, async (request, mode) => {
    if (mode !== 'execute') return { ok: true, data: [] };
    count++;
    return count === 1 ? { ok: false, code: 'NCC_API_WRITE_UNKNOWN', message: 'raw' }
      : { ok: false, code: 'NCC_API_REJECTED', stage: 'execute', reason: 'access', message: 'raw' };
  });
  const args = { requestId: 'original', apiId: 'u', data: { id: 'a' } };
  const failed = await call('execute', args);
  assert.equal(failed.state, 'outcome_unknown');
  assert.equal(failed.executionStopped, true);
  assert.equal((await call('execute', args)).executionId, failed.executionId);
  assert.equal(service.run(runId).state, 'needs_verification');
  const later = { ...args, requestId: 'different', data: { id: 'b' } };
  await assert.rejects(call('execute', later), { code: 'OUTCOME_UNKNOWN' });
  const read = await call('query', { apiId: 'q0', data: {} });
  await assert.rejects(call('execute', later), { code: 'OUTCOME_UNKNOWN' });
  const rejected = await call('execute', { ...later, resolutions: [{ executionId: failed.executionId,
    observationId: read.observationId, note: 'Checked original record' }] });
  assert.equal(rejected.state, 'failed');
  assert.equal(count, 2);
  assert.doesNotMatch(JSON.stringify([failed, rejected]), /raw/);
});

test('orphan reconciliation uses the saved native receipt or marks an unconfirmed write unknown', async t => {
  const { call, runId, service } = withActions(t, async () => ({ ok: true, data: { id: 'A' } }));
  const args = { requestId: 'apply-once', apiId: 'u', data: { id: 'A' } };
  const receipt = await call('execute', args);
  const [record] = service.executions(runId);
  // Simulate an owner exiting on either side of the atomic result write.
  const interrupted = { ...record, state: 'running', executionStopped: false, result: null };
  service.store.put('execution', record.executionId, interrupted);
  service.failUnclaimed(interrupted);
  assert.equal((await call('execute', args)).executionId, receipt.executionId);
  assert.equal(service.executions(runId)[0].state, 'succeeded');
  const pending = { ...interrupted, providerPid: process.pid, directory: path.join(record.directory, 'unfinished') };
  service.store.put('execution', record.executionId, pending);
  service.failUnclaimed(pending);
  assert.equal(service.executions(runId)[0].state, 'running');
  service.failUnclaimed({ ...pending, providerPid: undefined });
  assert.equal(service.executions(runId)[0].state, 'outcome_unknown');
  assert.equal(service.run(runId).state, 'needs_verification');
});

test('the exchange account is explicit, not the token data source or an inferred login', async t => {
  const sent = [];
  const { call, install, index } = withActions(t, async input => {
    sent.push(input.data);
    return { ok: true };
  });
  const args = { apiId: 'u', requestId: 'exchange', data: { ufinterface: { bill: {} } }, useBoundAccount: true };
  await assert.rejects(call('execute', args), { code: 'NCC_API_ACCOUNT_UNBOUND' });
  install({ ...index, exchangeAccount: 'BOOK' });
  await call('execute', args);
  assert.deepEqual(sent, [{ ufinterface: { bill: {}, account: 'BOOK' } }]);
  assert.equal(args.data.ufinterface.account, undefined);
  await call('query', { code: '01', useBoundAccount: true, data: { ufinterface: { data: {} } } });
  assert.deepEqual(sent[1], { ufinterface: { data: {}, account: 'BOOK' } });
  install({ ...index, exchangeAccount: 'DIFFERENT' });
  await assert.rejects(call('execute', args), { code: 'REQUEST_CONFLICT' });
});

test('exchange envelopes can fail inside a successful HTTP / OpenAPI response', () => {
  const { execFileSync } = require('node:child_process');
  const script = path.resolve(__dirname, '../scripts/ncc-openapi.py');
  const output = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-B', '-X', 'utf8', '-c', [
    'import json, runpy, sys',
    'check = runpy.run_path(sys.argv[1])["exchange_result"]',
    'bad = {"resultcode": "32001", "resultdescription": "code 已存在: not-for-output", "bdocid": "not-a-receipt"}',
    'good = {"bdocid": "ABC", "resultdescription": "other private text"}',
    'def run(flag, entries):',
    '    return check({"ufinterface": {"successful": flag, "sendresult": entries}}, {"code": "x"})',
    'print(json.dumps([run("N", [bad]), run("Y", good), run("N", [good, bad]), run(None, [])]))'
  ].join('\n'), script], { encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(output, /not-for-output|not-a-receipt|private text/);
  const [failed, success, partial, unknown] = JSON.parse(output);
  assert.equal(failed.code, 'NCC_API_REJECTED');
  assert.equal(failed.platformCode, '32001');
  assert.deepEqual(success, { ok: true, data: [{ bdocid: 'ABC' }] });
  assert.equal(partial.code, 'NCC_API_WRITE_UNKNOWN');
  assert.equal(unknown.code, 'NCC_API_WRITE_UNKNOWN');
});

test('a scalar from a query cannot be mistaken for an empty result or a client exception', () => {
  const { execFileSync } = require('node:child_process');
  const script = path.resolve(__dirname, '../scripts/ncc-openapi.py');
  const output = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-B', '-X', 'utf8', '-c', [
    'import json, runpy, sys',
    'check = runpy.run_path(sys.argv[1])["query_result"]',
    'print(json.dumps([check("not-for-output"), check({"success": True, "data": []})]))'
  ].join('\n'), script], { encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(output, /not-for-output/);
  const [error, empty] = JSON.parse(output);
  assert.equal(error.code, 'NCC_API_INVALID_RESPONSE');
  assert.equal(error.kind, 'str');
  assert.deepEqual(empty, { ok: true, data: [], pagination: {} });
});

test('invalid directory detail JSON is reported as missing evidence, not an empty definition', async () => {
  const api = { uri: '/nccloud/api/opm/category/getDetailAPIInfo' };
  await assert.rejects(queryApi(catalog, api, { data: {} },
    async () => ({ ok: false, code: 'NCC_API_INVALID_RESPONSE' })), /ncc_api_describe/);
});

test('an FX transport error suggests the corresponding web query but never launches it', async () => {
  const fx = { uri: '/nccloud/api/arap/recagiotage/detailquery', code: 'fx', name: '应收汇兑损益明细查询' };
  const item = findApis({ apis: [fx] }, { keyword: '汇兑' }).items[0];
  assert.deepEqual(item.web, { operation: 'ncc_fx_query', side: 'ar', view: 'detail' });
  await assert.rejects(queryApi(catalog, fx, { data: {} }, async () =>
    ({ ok: false, code: 'NCC_API_REJECTED', platformCode: 'HTTP_500' })), /ncc_fx_query/);
});
