'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeCatalog, find } = require('../src/flagship-openapi');
const { project } = require('../src/query-projection');
const { readCandidates } = require('../src/flagship-search');
const { apiIntent } = require('../src/flagship-read');
const { planRead, readPage, suggestedRead, formulaHint, recoverProjection, keyedStart, readNext } = require('../src/flagship-plan');

test('read discovery separates action, business family, grant and module on an unindexed snapshot', () => {
  const row = (name, path, application = 'one') => ({ apiId: path, name, groups: [],
    grants: [{ path, application, published: true }] });
  const items = [
    row('Receipt details inquiry', '/EFI/collection/detail'), row('收款详情查询', '/fi/receivebill/detail'),
    row('Receipt list query', '/EFI/collection/list'), row('Delete Receipt Detail', '/bad/collection/detail'),
    row('Supplier Classification Detail Inquiry', '/vendorclassification/detail'),
    row('Supplier Profile Detail Inquiry', '/vendor/detail'), row('Department Tree Query', '/admindept/tree'),
    row('Department Condition Query', '/basedoc/dept/list'), row('Expense Item Inquiry', '/fi/bd/v1/querydata'),
    row('Payment application detail query', '/EFI/paymentApply/detail'),
    row('Outstanding payment application detail inquiry', '/RBSM/bill/paymentapply/detail'),
    row('Customer List Query', '/merchant/newlist'), row('Customer batch detail query', '/merchant/newBatchDetail'),
    row('Accounts Receivable Settlement List Detail Inquiry', '/EFI/receivable/detail'),
    row('Accounts Receivable Settlement List Query', '/EFI/receivable/list')
  ];
  const catalog = { items };
  const paths = goal => readCandidates(catalog, apiIntent(goal)).map(c => c.path);
  assert.deepEqual(paths('只查授权目录，供应商详情，不要供应商分类、列表或批量接口。'), ['/vendor/detail']);
  assert.deepEqual(paths('查收款单明细 Receipt details inquiry 的必填参数'), ['/EFI/collection/detail']);
  assert.deepEqual(paths('查收款单明细'), ['/EFI/collection/detail', '/fi/receivebill/detail']);
  assert.deepEqual(paths('核对财务 EFI 付款申请单明细，列出请求参数'), ['/EFI/paymentApply/detail']);
  assert.deepEqual(paths('查应收结算单明细，code 是否必填'), ['/EFI/receivable/detail']);
  assert.deepEqual(paths('查部门平铺列表，不要部门树'), ['/basedoc/dept/list']);
  assert.deepEqual(paths('只查部门树接口路径'), ['/admindept/tree']);
  assert.deepEqual(paths('查费用项目第一条'), ['/fi/bd/v1/querydata']);
  assert.deepEqual(paths('查客户详情'), []);
  assert.equal(apiIntent('查询客户编码 AB 是否启用').mode, 'read');
  assert.equal(apiIntent('在旗舰版配置身份下只读查询客户编码 AB 的启用状态').mode, 'read');
  assert.equal(apiIntent('查询客户配置字段'), undefined);
  assert.equal(apiIntent('将客户调整为停用状态').mode, 'write');
  assert.equal(apiIntent('按客户编码 AB 查询停用标志').mode, 'read');
  assert.equal(apiIntent('设置客户停用标志').mode, 'write');
  assert.equal(apiIntent('页面核对客户编码和状态'), undefined);
  assert.equal(apiIntent('只查工具目录的客户必填参数'), undefined);
  assert.deepEqual(readCandidates({ items: [] }, apiIntent('查收款单明细')), []);
});

test('read plan builds only declared filters, pagination and wrappers; reports unsupported input before a request', () => {
  const def = { method: 'POST', path: '/demo/list', name: 'Item Query', published: true,
    request: [{ name: 'data', required: true, children: [{ name: 'code', array: true }] }] };
  const select = ['code', 'name'];
  assert.deepEqual(planRead(def, { select, limit: 1 }), { data: { data: {} }, select, limit: 1 });
  assert.deepEqual(planRead(def, { where: { code: 'A' }, select }).data, { data: { code: ['A'] } });
  assert.throws(() => planRead(def, { where: { id: 'x' }, select }), /id/);
  assert.throws(() => planRead({ ...def, name: 'Update Item' }, { select }), /查询/);
  assert.throws(() => planRead({ ...def, path: '/demo/detail' }, { select }), /定位/);
  assert.throws(() => planRead({ ...def, request: [{ name: 'company', required: true }] }, { select }), /company/);
  const paged = { ...def, request: [{ name: 'fields', required: true, type: 'string' },
    { name: 'pageIndex' }, { name: 'pageSize' }], query: [{ name: 'code' }] };
  assert.deepEqual(planRead(paged, { select: ['name'], where: { code: 'A' }, limit: 1, formulaUri: 'demo.Item' }),
    { data: { fields: 'code,name,id', pageIndex: 1, pageSize: 2 }, queryParams: { code: 'A' }, select: ['name'], limit: 1 });
});

test('planned reads preserve known values and supplement only an exact, unique, unpaged match', async () => {
  const row = { code: 'A', id: '987654321098765432', active: false, qty: 0, alias: null, text: '' };
  const plan = { select: ['active', 'qty', 'alias', 'text', 'org.name'], limit: 1,
    where: { code: 'A' }, formulaUri: 'demo.Item' };
  const calls = [];
  const read = (rows, page = {}) => readPage(rows, page, plan, async args => {
    calls.push(args);
    return { results: [{ field: 'org.name', result: { isSuccess: true, excuteResult: null } }] };
  });
  const result = await read([row]);
  assert.deepEqual(result.rows, [{ active: false, qty: 0, alias: null, text: '' }]);
  assert.deepEqual(result.apiMissing, ['org.name']);
  assert.equal(result.formula.results[0].result.excuteResult, null);
  assert.deepEqual((await read([{ ...row, code: 'B' }])).rows, []);
  assert.equal((await read([row], { recordCount: 2 })).ok, false);
  assert.equal((await read([row, row])).ok, false);
  assert.equal((await read([{ ...row, id: null }])).ok, false);
  assert.equal((await read([])).count, 0);
  await assert.rejects(read(['not rows']), { code: 'INVALID_QUERY_ROWS' });
  const absent = await readPage([row], {}, plan, async () => ({
    results: [{ field: 'org.name', result: { isSuccess: true } }]
  }));
  assert.equal(absent.ok, false);
  assert.deepEqual(calls, [{ uri: 'demo.Item', key: 'id', value: row.id, fields: ['org.name'] }]);
});

test('a keyed empty answer is distinct from a null payload, other rows, absent keys and inconsistent totals', async () => {
  const plan = { select: ['code', 'name'], where: { code: 'requested' }, formulaUri: 'demo.Item' };
  const check = (rows, pagination = {}) => readPage(rows, pagination, plan, () => assert.fail('no unique match'));
  const empty = await check([], { recordCount: 0 });
  assert.deepEqual(empty.match, { keys: ['code'], received: 0, status: 'empty' });
  assert.equal(empty.count, 0);
  assert.match(readNext({ result: empty }), /匹配 0 条/);
  const other = await check([{ code: 'other' }]);
  assert.equal(other.match.status, 'mismatch');
  assert.equal(other.unmatched, 1);
  assert.deepEqual(other.rows, []);
  for (const incomplete of [await check(null), await check([{ name: 'unknown' }]), await check([{ code: null }]),
    await check([], { recordCount: 7 }), await check([{ code: 'requested' }], { recordCount: 0 })]) {
    assert.equal(incomplete.match.status, 'unverified');
    assert.equal(incomplete.ok, false);
    assert.match(readNext({ result: incomplete }), /不能判定不存在/);
  }
  const row = await check([{ code: 'requested', name: null }]);
  assert.equal(row.match.status, 'matched');
  assert.equal(row.rows[0].name, null);
  assert.equal((await readPage([], {}, { select: ['name'] })).match, undefined);
});

test('one failed expression does not erase a successful null; polarity of the returned flag is explicit', async () => {
  const plan = { select: ['enabled', 'shortname', 'qty'], where: { code: 'A' }, formulaUri: 'demo.unit.Business' };
  const row = { id: '17', code: 'A', stopStatus: false };
  const mixed = await readPage([row], {}, plan, async () => ({ results: [
    { field: 'enabled', result: { isSuccess: false, excuteResult: null } },
    { field: 'shortname', result: { isSuccess: true, excuteResult: null } },
    { field: 'qty', result: { isSuccess: true, excuteResult: 0 } }
  ] }));
  assert.deepEqual(mixed.relatedFlags, [{ field: 'stopStatus', value: false, meaning: '停用标志' }]);
  assert.deepEqual(mixed.supplemented, { shortname: null, qty: 0 });
  assert.deepEqual(mixed.unresolved, ['enabled']);
  assert.equal(mixed.ok, false);
  assert.deepEqual(mixed.rows, [{}]);
  const numeric = await readPage([{ ...row, stopStatus: 2 }], {}, { ...plan, formulaUri: undefined });
  assert.equal(numeric.relatedFlags, undefined);
});

test('an oversized formula error cannot truncate the next result or modify the original observation', () => {
  const raw = { rows: [{ active: false }], supplemented: { alias: null }, unresolved: ['enabled'],
    formula: { results: [
      { field: 'enabled', result: { isSuccess: false, errorMessage: 'absent', errorThrowable: 'x'.repeat(20000) } },
      { field: 'alias', result: { isSuccess: true, excuteResult: null } }
    ] } };
  const { createService } = require('../src/service');
  const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'projected-read-'));
  const service = createService({ dataDir: dir });
  const execution = { state: 'succeeded', executionId: 'e', businessTool: 'flagship_api_read', result: raw };
  const visible = service.executionView(execution);
  assert.deepEqual(service.executionStatus(execution, {}).result, visible.result);
  assert.equal(service.executionView({ ...execution, businessTool: 'other' }).result.truncated, true);
  service.close();
  require('node:fs').rmSync(dir, { recursive: true, force: true });
  assert.equal(visible.result.formula.rawExecutionId, 'e');
  assert.equal(visible.result.formula.results[1].result.excuteResult, null);
  assert.equal(visible.result.formula.results[0].result.isSuccess, false);
  assert.deepEqual(visible.result.supplemented, { alias: null });
  assert.ok(JSON.stringify(visible).length < 1000);
  assert.equal(raw.formula.results[0].result.errorThrowable.length, 20000);
});

test('a failed raw projection can suggest the field-aware query without erasing constraints', () => {
  const args = { apiId: 'a', application: 'one', data: { pageIndex: 1, pageSize: 4, code: 'AB' },
    select: ['enabled', 'shortname'], limit: 1 };
  const goal = '核对 demo.party.Merchant 的简称';
  const next = recoverProjection('r', goal, args);
  assert.equal(next.arguments.operation, 'flagship_api_read');
  assert.deepEqual(next.arguments.args, { apiId: 'a', application: 'one', where: { code: 'AB' },
    select: args.select, limit: 1, formulaUri: 'demo.party.Merchant' });
  for (const more of [{ queryParams: { tenant: 'a' } }, { offset: 1 }, { data: { code: 'AB', status: 1 } },
    { data: { code: 'AB', pageIndex: 2 } }, { bankInfo: true }, { data: {} }]) {
    assert.equal(recoverProjection('r', goal, { ...args, ...more }), undefined);
  }
});

test('typed catalog intent and keyed reads do not require another round of tool discovery', () => {
  assert.equal(apiIntent('部门详情', 'catalog').stage, 'catalog');
  assert.equal(apiIntent('配置身份 目录搜索：部门详情单条查询接口').stage, 'catalog');
  assert.equal(apiIntent('部门列表', 'rows').stage, 'rows');
  assert.equal(apiIntent('更新部门', 'rows').mode, 'write');
  assert.equal(apiIntent('只查目录：部门详情', 'rows').stage, 'catalog');
  const api = { apiId: 'list', application: 'test' };
  const args = keyedStart('按客户编码 AA-32 查询名称、是否启用和简称，补查对象全名 demo.customer.Merchant', api);
  assert.deepEqual(args, { ...api, where: { code: 'AA-32' }, select: ['code', 'name', 'shortname', 'enabled'],
    formulaUri: 'demo.customer.Merchant' });
  const other = keyedStart('查询物料编码 A12，用业务对象 demo.goods.Material.weight 补查', api);
  assert.deepEqual(other.select, ['code', 'weight']);
  assert.equal(keyedStart('查询物料编码 A12 的名称', api), undefined);
});

test('negative process instructions do not request acceptance, a mutation or bank filtering', () => {
  const goal = '只读核对应收结算单明细的请求参数；不得取业务数据、不得写入。';
  assert.equal(apiIntent(goal).stage, 'definition');
  const query = apiIntent('在旗舰版配置环境，按费用项目编码 AA 查名称，无需正式验收。');
  assert.equal(query.stage, 'rows');
  assert.equal(query.keyed, true);
  assert.equal(apiIntent('查客户编码 A 的名称，不查银行或联系方式。').bankInfo, false);
  assert.equal(apiIntent('查看有银行信息的供应商，禁止写入').bankInfo, true);
  assert.equal(apiIntent('查询没有银行信息的供应商'), undefined);
  assert.equal(apiIntent('查询未验收的客户'), undefined);
  assert.equal(apiIntent('查询客户后进行正式验收'), undefined);
  assert.equal(apiIntent('查客户并修改名称，不做验收').mode, 'write');
  assert.equal(apiIntent('只查目录：客户详情，不做验收', 'rows').stage, 'catalog');
});

test('projection aliases are not key values or commands', () => {
  const first = apiIntent('只读查询部门列表第一条的部门编码 code 和名称 name，不做任何写入。', 'rows');
  assert.equal(first.keyed, false);
  assert.equal(first.mode, 'read');
  assert.equal(apiIntent('按客户编码 code=AB 查询名称 name').keyed, true);
  assert.equal(apiIntent('查客户编码 AA 的是否启用 enable、简称，字段 code/name/enable/shortname').mode, 'read');
  assert.equal(apiIntent('只读查询客户的 code、name、enable、shortname').mode, 'read');
  assert.equal(apiIntent('query customer name, enable customer').mode, 'write');
  assert.equal(apiIntent('按客户编码 AB 查询名称并启用').mode, 'write');
});

test('the next formula uses the returned id and only explicitly named missing fields', async () => {
  const hint = formulaHint('按命中的内部 id 核实 demo.unit.Business.shortname');
  const params = { runId: 'current', where: { code: 'A' }, select: ['enabled', 'shortname'], hint };
  const row = { code: 'A', id: 'uid', stopStatus: false };
  const page = await readPage([row], {}, params, () => assert.fail('an inferred formula must not run'));
  assert.deepEqual(page.nextCall.arguments, { runId: 'current', operation: 'flagship_formula_query',
    args: { uri: 'demo.unit.Business', key: 'id', value: 'uid', fields: ['shortname'] } });
  assert.equal((await readPage([row, row], {}, params)).nextCall, undefined);
  assert.equal((await readPage([row], { recordCount: 2 }, params)).nextCall, undefined);
  assert.equal(formulaHint('补查 demo.unit.First 和 demo.unit.Second'), undefined);
});

test('missing object names offer a scoped fill-in template without guessing, re-querying or leaking a hidden id', async () => {
  const row = { id: 'internal', code: 'A', stopStatus: false, weight: null };
  const plan = { runId: 'r', apiId: 'list', application: 'app', where: { code: 'A' },
    select: ['code', 'weight', 'enabled', 'unit'] };
  const page = await readPage([row], {}, plan, () => assert.fail('no known object'));
  assert.equal(page.nextCall, undefined);
  assert.deepEqual(page.supplementTemplate.arguments, { runId: 'r', operation: 'flagship_api_read',
    args: { apiId: 'list', application: 'app', where: { code: 'A' }, select: ['unit'] } });
  assert.equal(JSON.stringify(page).includes('internal'), false);
  assert.match(readNext({ result: page }), /args.formulaUri/);
  const visible = await readPage([row], {}, { ...plan, select: ['id', 'unit'] });
  assert.deepEqual(visible.supplementTemplate.arguments, { runId: 'r', operation: 'flagship_formula_query',
    args: { key: 'id', value: 'internal', fields: ['unit'] } });
  assert.match(readNext({ result: visible }), /args.uri/);
  assert.equal((await readPage([row, row], {}, plan)).supplementTemplate, undefined);
  assert.equal((await readPage([row], {}, { ...plan, where: {} })).supplementTemplate, undefined);
  assert.equal((await readPage([row], {}, { ...plan, select: ['weight'] })).supplementTemplate, undefined);
});

test('definition suggests a code read only from a unique explicit condition and declared fields', () => {
  const def = { apiId: 'arg', published: true, kind: 'query', request: [{ name: 'code' }],
    response: [{ name: 'data', children: [{ name: 'recordList', children: [
      { name: 'code' }, { name: 'name' }, { name: 'shortName' }, { name: 'stopStatus' }, { name: 'unused' }
    ] }] }] };
  const goal = '查询供应商编码 AA-32 的名称、启用状态和简称，必要时用 demo.partner.Supplier 补查';
  const call = suggestedRead('r', goal, def);
  assert.deepEqual(call.arguments, { runId: 'r', operation: 'flagship_api_read',
    args: { apiId: 'arg', where: { code: 'AA-32' }, select: ['code', 'name', 'shortName', 'stopStatus'],
      formulaUri: 'demo.partner.Supplier' } });
  assert.equal(suggestedRead('r', goal + ' 和编码 BB-04', def), undefined);
  assert.equal(suggestedRead('r', goal, { ...def, request: [{ name: 'id' }] }), undefined);
  assert.equal(suggestedRead('r', goal, { ...def, kind: 'write' }), undefined);
});

test('join grants by stable ID, retaining alternate groups and grant-only entries', () => {
  const docs = [{ apiId: 'a', name: 'List', group: 'Sales' }, { apiId: 'a', name: 'List', group: 'Other' },
    { apiId: 'b', name: 'List', group: 'Public' }];
  const items = mergeCatalog(docs, [{ application: 'One', rows: [
    { apiId: 'a', name: 'List', path: '/orders/list', published: true },
    { apiId: 'c', name: 'Private', path: '/hidden/list', published: false }
  ] }]);
  assert.equal(items.length, 3);
  assert.equal(items[0].groups.length, 2);
  assert.equal(find({ items }, { application: 'One', keyword: 'orders' }).matched, 1);
  assert.equal(find({ items }, { granted: false }).items[0].apiId, 'b');
  assert.equal(find({ items }, { granted: true, offset: 1 }).items[0].apiId, 'c');
  // Bilingual and multi-word search finds English APIs from Chinese queries and ranks non-_copy first.
  const biItems = [
    { apiId: 'd1', name: 'Department List_copy', groups: [], grants: [{ application: 'One', path: '/dept/list', published: true }] },
    { apiId: 'd2', name: 'Department Condition Query', groups: [], grants: [{ application: 'One', path: '/basedoc/dept/list', published: true }] },
    { apiId: 'w1', name: 'Batch Modification of Role Status', groups: [], grants: [{ application: 'One', path: '/role/hiden', published: true }] }
  ];
  const deptHit = find({ items: biItems }, { keyword: '部门 列表', granted: true });
  assert.equal(deptHit.matched, 2);
  assert.equal(deptHit.items[0].apiId, 'd2');
  assert.equal(find({ items: biItems }, { keyword: '角色 状态', granted: true }).items[0].apiId, 'w1');
});

test('compact catalog searches intersect concepts and keep application paths and snapshots isolated', () => {
  const entry = (apiId, name, path, group) => ({ apiId, name, groups: [[group]], grants: [{ application: 'A', path }] });
  const flat = entry('flat', 'Department Condition Query', '/dept/list');
  const tree = entry('tree', 'Department Tree Query', '/admindept/tree');
  const catalog = { items: [tree, entry('other', 'Employee List', '/employee/list'),
    entry('save', 'Department Save', '/dept/save'), flat,
    entry('classification', 'Supplier Classification Detail Inquiry', '/vendorclassification/detail'),
    entry('vendor', 'Supplier Profile Detail Inquiry', '/vendor/detail'),
    entry('del', 'Delete Customer Bank', '/merchant/deleteBank'),
    entry('financial', 'Customer Detail Inquiry_copy', '/merchant/financial/list'),
    entry('status', 'Batch Modification of Role Status', '/role/hiden')] };
  flat.grants.push({ application: 'B', path: '/b/private' });
  const ids = (keyword, extra) => find(catalog, { keyword, ...extra }).items.map(row => row.apiId);
  assert.deepEqual(ids('部门列表'), ['flat', 'tree']);
  assert.deepEqual(ids('部门 列表'), ids('部门列表'));
  assert.deepEqual(ids('部门树'), ['tree']);
  assert.deepEqual(ids('部门列表', { offset: 1, limit: 1 }), ['tree']);
  assert.deepEqual(ids('供应商详情'), ['vendor', 'classification']);
  assert.deepEqual(ids('客户银行'), ['financial', 'del']);
  assert.deepEqual(ids('删除客户银行'), ['del']);
  assert.deepEqual(ids('角色状态'), ['status']);
  assert.deepEqual(ids('部门 private', { application: 'A' }), []);
  assert.deepEqual(ids('部门 private', { application: 'B' }), ['flat']);
  assert.deepEqual(find({ items: [tree] }, { keyword: '部门列表' }).items, [tree]);
});

test('keep sparse rows across the flagship recordList envelope', () => {
  const data = { recordList: [{ id: 1 }, { id: 2, contact: { value: 'x' } }] };
  const page = project(data, { rowsAt: 'recordList', select: ['id', 'contact.value'] });
  assert.deepEqual(page.missingCounts, { 'contact.value': 1 });
  assert.equal(page.rows[0]['contact.value'], null);
});

const { contract, buildRequest } = require('../src/flagship-contract');
const { resolveGrant, query } = require('../src/flagship-gateway');

test('gateway requires a single published read route from the selected application', () => {
  const item = { apiId: 'a', grants: ['one', 'two'].map(application =>
    ({ application, path: '/yonbip/order/list', published: true })) };
  const resolve = application => resolveGrant({ items: [item] }, { apiId: 'a', application });
  assert.throws(() => resolve(), /one published/);
  assert.equal(resolve('two').application, 'two');
  item.grants[0].published = false;
  assert.equal(resolve().application, 'two');
});

test('metadata, not verb or suffix, selects the execution boundary', () => {
  const api = { published: true, method: 'GET', path: '/test/opaque' };
  assert.equal(contract({ ...api, name: 'Employee List Query' }).kind, 'query');
  for (const name of ['Delete address', 'Issue tax invoices for settlement list', 'Withdrawal of settlement list']) {
    assert.equal(contract({ ...api, name, path: '/test/list' }).operation, 'flagship_api_execute');
  }
  assert.equal(contract({ ...api, apiType: 5, name: 'Query_copy' }).kind, 'write');
  assert.equal(contract({ ...api, name: 'Batch Preservation', apiType: 2 }).kind, 'write');
  assert.equal(contract({ ...api, published: false }).operation, null);
  assert.equal(contract(api).operation, 'flagship_api_execute');
  for (const path of ['/foo/../list', 'https://example.com/list', '//example.org']) {
    assert.throws(() => contract({ ...api, path }));
  }
});

test('encode path, repeated GET parameters, form and file fields without credential overrides', () => {
  const api = { method: 'GET', path: '/service/{id}' };
  const args = { pathParams: { id: 'a b' }, data: { name: ['one', 'two'] } };
  const { url, init } = buildRequest(api, args);
  assert.equal(url.pathname, '/iuap-api-gateway/service/a%20b');
  assert.deepEqual(url.searchParams.getAll('name'), args.data.name);
  assert.equal(init.body, undefined);
  assert.throws(() => buildRequest(api, { ...args, data: { access_token: 'x' } }));
  assert.throws(() => buildRequest(api, { ...args, pathParams: { id: '..' } }));
  const post = { ...api, method: 'POST', contentType: 'application/x-www-form-urlencoded' };
  assert.equal(buildRequest(post, args).init.body.toString(), 'name=one&name=two');
  const files = [{ field: 'upload', type: 'text/plain', name: 'file.txt', base64: 'YQ==' }];
  const form = buildRequest({ ...post, contentType: 'multipart/form-data' }, { ...args, files });
  assert.equal(form.init.body.get('upload').size, 1);
});

test('bank details filter precedes projection, grouping and paging and distinguishes missing fields', () => {
  const rows = [{ bankAccounts: [] }, { bankAccount: '  ' }, { defaultBank: true, bankId: 'id' },
    { code: 'C1', bankAccounts: [{ accountNo: '' }, { accountNo: 'private' }] },
    { code: 'C2', bankName: 'example' }];
  const page = project(rows, { bankInfo: true, select: ['code'], limit: 1 });
  assert.equal(page.count, 2);
  assert.equal(page.bankInfo.scanned, 5);
  assert.deepEqual(page.bankInfo.matchedBy, ['bankAccounts.accountNo', 'bankName']);
  assert.deepEqual(page.rows, [{ code: 'C1' }]);
  assert.equal(page.nextOffset, 1);
  assert.equal(project(rows.slice(0, 2), { bankInfo: true }).bankInfo.status, 'no_match_on_page');
  assert.equal(project([{ id: 1 }], { bankInfo: true }).bankInfo.status, 'bank_fields_not_returned');
  assert.equal(project([], { bankInfo: true }).bankInfo.status, 'empty_page');
  assert.equal(project(rows, { bankInfo: true, groupBy: 'code' }).groups, 2);
});

test('gateway signs once per application, sends native POST reads and drops rejected sessions', async t => {
  const { publicEncrypt } = require('node:crypto');
  let signed = 0, requests = 0;
  t.mock.method(global, 'fetch', async url => {
    assert.equal(new URL(url).pathname, '/iuap-api-auth/open-auth/selfAppAuth/base/v1/getAccessToken');
    return { ok: true, text: async () => JSON.stringify({ code: '00000', data: { access_token: 'fixture' } }) };
  });
  const service = { async browserRun(round, { read }) {
    if (read) {
      assert.equal(round.code, undefined);
      return read();
    }
    signed++;
    const key = Buffer.from(round.args.publicKey, 'base64');
    const proof = publicEncrypt({ key, format: 'der', type: 'spki', oaepHash: 'sha256' }, Buffer.from('{}'));
    return { state: 'succeeded', result: { definition: { path: round.args.path, published: true, method: 'POST', name: 'Order query' }, proof: proof.toString('base64') } };
  } };
  const context = { binding: { tenantId: 'test', userId: 'one' }, revision: '1' };
  const args = { apiId: 'orders', data: { pageIndex: 2 }, select: ['id'] };
  const grant = { application: 'sales', path: '/yonbip/orders/list' };
  const run = () => query(service, context, args, grant, async (url, options) => {
    assert.equal(url.pathname, '/iuap-api-gateway/yonbip/orders/list');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), args.data);
    if (++requests === 3) return { code: '401' };
    return { code: '200', data: { recordList: [{ id: 4, extra: 3 }], pageIndex: 2 } };
  });
  assert.deepEqual((await run()).rows, [{ id: 4 }]);
  assert.equal((await run()).reusedToken, true);
  const batch = await query(service, context, { apiId: 'orders', select: ['id'],
    requests: [3, 4].map(pageIndex => ({ data: { pageIndex } })) }, grant, async (_, init) => {
    const { pageIndex } = JSON.parse(init.body);
    return { code: '200', data: { recordList: [{ id: pageIndex, other: true }], pageIndex } };
  });
  assert.deepEqual(batch.pages.map(p => p.rows), [[{ id: 3 }], [{ id: 4 }]]);
  assert.ok(batch.pages.every(p => p.reusedToken && p.timings.responseMs >= 0));
  assert.ok(batch.timings.totalMs >= batch.timings.batchMs);
  const empty = await query(service, context, args, grant, async () => ({ code: '200', data: [] }));
  assert.equal(empty.match, undefined); // raw query does not verify equality
  assert.match(readNext({ result: empty }), /按原请求和分页范围/);
  assert.equal(signed, 1);
  await assert.rejects(run(), /401/);
  assert.equal(requests, 3);
  assert.equal((await run()).reusedToken, false);
  assert.equal(signed, 2);
  grant.application = 'other';
  assert.equal((await run()).reusedToken, false);
});

test('a cold read gets request metadata during preparation; only one complete successful row set is accepted', async t => {
  const { publicEncrypt } = require('node:crypto');
  t.mock.method(global, 'fetch', async () => ({ ok: true,
    text: async () => JSON.stringify({ code: '200', data: { access_token: 'fixture' } }) }));
  const plan = { select: ['id', 'name'], limit: 1 };
  const grant = { path: '/demo/dept/list', application: 'smart-read' };
  const context = { plan, binding: { tenantId: 'demo', userId: 'reader' }, revision: '1' };
  const args = { apiId: 'flat', ...plan };
  let prepares = 0;
  const service = { async browserRun(round, { read }) {
    if (read) {
      assert.equal(round.businessTool, 'flagship_api_read');
      return read();
    }
    prepares++;
    assert.equal(round.businessTool, 'flagship_gateway_prepare');
    assert.equal(round.args.withRequest, true);
    const key = Buffer.from(round.args.publicKey, 'base64');
    const proof = publicEncrypt({ key, format: 'der', type: 'spki', oaepHash: 'sha256' }, Buffer.from('{}'));
    const definition = { apiId: args.apiId, path: grant.path, published: true, method: 'POST',
      name: 'Department Query', request: [{ name: 'data', children: [{ name: 'code', array: true }] }] };
    return { state: 'succeeded', result: { definition, proof: proof.toString('base64') } };
  } };
  const send = data => query(service, context, args, grant, async (_, init) => {
    assert.deepEqual(JSON.parse(init.body), { data: {} });
    return { code: '200', data };
  });
  const rows = '[{"id":90071992547409931,"name":"a}{b"},{"id":2,"name":"two"}]';
  const receipt = JSON.stringify({ code: 200, message: 'OK', data: 'a"}{b' });
  const list = '{"code":"200","data":' + rows + '}';
  const page = await send(receipt + list);
  assert.equal(page.envelopeCount, 2);
  assert.equal(page.count, 2);
  assert.deepEqual(page.rows, [{ id: '90071992547409931', name: 'a}{b' }]);
  assert.deepEqual((await send(rows)).rows, page.rows);
  await assert.rejects(send('{"code":403,"data":"no"}' + list), { code: 'GATEWAY_FRAME_FAILED' });
  for (const invalid of [list + list, receipt + list.slice(0, -1), receipt + list + 'trailing']) {
    await assert.rejects(send(invalid), { code: 'INVALID_QUERY_ROWS' });
  }
  plan.where = { code: 'TEST' };
  const exact = data => query(service, context, args, grant, async (_, init) => {
    assert.deepEqual(JSON.parse(init.body), { data: { code: ['TEST'] } });
    return { code: '200', data };
  });
  assert.equal((await exact(null)).match.status, 'unverified');
  assert.equal((await exact([])).match.status, 'empty');
  assert.equal((await exact({ recordCount: 0 })).match.status, 'empty');
  assert.equal(prepares, 1);
});

test('a GET mutation is never dispatched as a read; execute uses native write identity and separates body', async t => {
  const { publicEncrypt } = require('node:crypto');
  t.mock.method(global, 'fetch', async () => ({ ok: true,
    text: async () => JSON.stringify({ code: '200', data: { access_token: 'fixture' } }) }));
  const context = { runId: 'test', binding: { tenantId: 'fixture', userId: 'two' }, revision: '2' };
  const args = { apiId: 'disable', data: { id: '123' } };
  const grant = { application: 'items', path: '/test/{org}/list' };
  let calls = 0;
  const service = { async browserRun(round, options) {
    if (round.businessTool === 'flagship_gateway_prepare') {
      const key = Buffer.from(round.args.publicKey || '', 'base64');
      const proof = key.length ? publicEncrypt({ key, format: 'der', type: 'spki', oaepHash: 'sha256' },
        Buffer.from('{}')).toString('base64') : undefined;
      return { state: 'succeeded', result: { proof, definition: {
        path: grant.path, method: 'GET', name: 'Disable item', published: true
      } } };
    }
    assert.equal(round.purpose, 'execute');
    assert.equal(round.requestId, 'write-key');
    assert.equal(round.args.data, undefined);
    assert.equal(options.body.data, args.data);
    return options.write();
  } };
  const invoke = () => query(service, context, args, grant, async (url, init) => {
    calls++;
    assert.equal(init.method, 'GET');
    assert.equal(url.pathname, '/iuap-api-gateway/test/X/list');
    assert.equal(url.searchParams.get('id'), '123');
    return { code: '200', data: { successCount: 1 } };
  });
  await assert.rejects(invoke(), /Use flagship_api_execute/);
  context.write = true;
  await assert.rejects(invoke(), /requestId/);
  args.requestId = 'write-key';
  args.pathParams = { org: 'X' };
  assert.equal((await invoke()).data.successCount, 1);
  assert.equal(calls, 1);
  for (const [message, expected] of [
    ['Invalid field: name 123456789', 'Invalid field: name [redacted]'],
    ['access_token=private', undefined]
  ]) {
    t.mock.method(global, 'fetch', async () => new Response(JSON.stringify({
      code: 'FIELD_01', message, data: { private: true }
    }), { status: 400 }));
    await assert.rejects(query(service, context, args, grant), error => {
      assert.deepEqual(error.gateway, { code: 'FIELD_01', httpStatus: '400',
        ...(expected && { message: expected }) });
      assert.equal(error.rejected, undefined);
      return true;
    });
  }
});

test('single-record query supplements only absent fields and keeps original gateway and formula evidence', async t => {
  const { publicEncrypt } = require('node:crypto');
  const grant = { application: 'supplement', path: '/fixture/detail' };
  const args = { apiId: 'by-id', data: { id: '17' }, limit: 1,
    select: ['name', 'enabled', 'qty', 'alias', 'org.code', 'org.code'],
    formulaFallback: { uri: 'demo.Customer', key: 'id', value: '17' } };
  const row = { id: 17, name: 'fixture', enabled: false, qty: 0, alias: null };
  const calls = [];
  const context = { runId: 'original', binding: { tenantId: 'fixture', userId: 'reader' }, revision: 'v1',
    async readFormula(input) {
      calls.push(input);
      return { results: [{ field: 'org.code', result: { data: 'A' } }] };
    } };
  t.mock.method(global, 'fetch', async () => ({ ok: true,
    text: async () => JSON.stringify({ code: '200', data: { access_token: 'fixture' } }) }));
  const service = { async browserRun(round, { read }) {
    if (read) {
      assert.equal(round.purpose, 'observe');
      assert.equal(round.runId, 'original');
      return read();
    }
    const key = Buffer.from(round.args.publicKey, 'base64');
    const proof = publicEncrypt({ key, format: 'der', type: 'spki', oaepHash: 'sha256' }, Buffer.from('{}'));
    return { state: 'succeeded', result: { proof: proof.toString('base64'),
      definition: { path: grant.path, method: 'GET', published: true, name: 'Customer Detail' } } };
  } };
  const run = (recordList, code = '200', input = args) =>
    query(service, context, input, grant, async url => {
      assert.equal(url.searchParams.has('formulaFallback'), false);
      return { code, data: { recordList } };
    });
  const result = await run([row]);
  assert.deepEqual(result.rows, [{ name: 'fixture', enabled: false, qty: 0, alias: null }]);
  assert.deepEqual(result.apiMissing, ['org.code']);
  assert.equal(result.formula.results[0].result.data, 'A');
  assert.deepEqual(calls, [{ runId: 'original', ...args.formulaFallback, fields: ['org.code'] }]);
  const full = await run([{ ...row, org: { code: null } }]);
  assert.equal(full.formula, undefined);
  assert.equal(full.rows[0]['org.code'], null);
  assert.equal((await run([])).count, 0);
  for (const rows of [[row, row], [{ id: '18' }], [{}]]) {
    await assert.rejects(run(rows), { code: 'FORMULA_RECORD_MISMATCH' });
  }
  await assert.rejects(run([row], '200', { ...args, formulaFallback: undefined }), { code: 'NCC_API_FIELD_NOT_FOUND' });
  for (const code of ['403', '500', '401']) await assert.rejects(run([row], code), /Gateway operation failed/);
  assert.equal(calls.length, 1);
  context.readFormula = async () => { throw Object.assign(Error('Identity mismatch'), { code: 'CLI_IDENTITY_MISMATCH' }); };
  const partial = await run([row]);
  assert.equal(partial.ok, false);
  assert.equal(partial.formula.error.code, 'CLI_IDENTITY_MISMATCH');
  assert.deepEqual(partial.rows, result.rows);
});

test('cold read can reselect a dropped portal panel once, never across identities or during a dialog', async t => {
  const { apps } = await import('../scripts/flagship-api.mjs');
  const vm = require('node:vm');
  const binding = { origin: 'https://example.test', tenantId: 't', userId: 'u' };
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  for (const mode of ['read', 'changed', 'dialog', 'sync', 'never']) {
    let opens = 0;
    const row = { querySelector: () => ({ innerText: 'example' }), offsetWidth: 1,
      children: Array.from({ length: 7 }, () => ({ innerText: 'Enable' })) };
    const context = vm.createContext({ location: binding, window: {
      diworkContext: async () => ({ userid: opens && mode === 'changed' ? 'other' : 'u', tenantid: 't' }),
      handlers: { openService() { opens++; } }
    }, document: {
      readyState: 'complete',
      querySelector: selector => selector === 'button' || (mode === 'dialog' && selector.includes('dialog')),
      querySelectorAll: () => {
        clock += 8100;
        return opens === 2 && mode === 'read' ? [row] : [];
      }
    } });
    const page = { evaluate: async (fn, input) => vm.runInContext('(' + fn + ')', context)(input) };
    const pending = apps(page, binding, mode !== 'sync');
    if (mode === 'read') assert.equal((await pending)[0], 'example');
    else await assert.rejects(pending, mode === 'changed' ? /Identity mismatch/ : /Not confirmed/);
    assert.equal(opens, mode === 'read' || mode === 'never' ? 2 : 1);
  }
});

test('switching applications waits for the current authorization list even in a reused document', async () => {
  const { authorize } = await import('../scripts/flagship-api.mjs');
  const vm = require('node:vm');
  let name, onload;
  class Request {
    open() {}
    addEventListener(event, cb) { if (event === 'load') onload = cb; }
    send(body) {
      assert.equal(JSON.parse(body).pageSize, 2000);
      this.responseText = JSON.stringify({ data: { totalElements: 1, content: [{ apiId: name }] } });
      setImmediate(() => onload.call(this));
    }
  }
  const link = { offsetWidth: 1, innerText: 'API Authorization', click() {
    const request = new Request();
    request.open('POST', '/api/listAuthApisByApp');
    request.send('{}');
  } };
  const context = vm.createContext({ window: { __grantPage: { total: 0, rows: [] } }, XMLHttpRequest: Request,
    location: { href: 'https://example.test/' }, URL, MouseEvent: class {},
    document: { querySelectorAll: selector => selector === 'li' ? [link] :
      [{ innerText: name, offsetWidth: 1, closest: () => ({ querySelector: () => ({ dispatchEvent() {} }) }) }] } });
  const page = { evaluate: (fn, input) => vm.runInContext('(' + fn + ')', context)(input) };
  for (name of ['one', 'two']) {
    const rows = await authorize(page, name, true);
    assert.equal(rows[0].apiId, name);
  }
});
