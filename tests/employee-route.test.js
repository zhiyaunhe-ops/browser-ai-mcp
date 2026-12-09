'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { lookupRoute, readEmployeeRoute } = require('../src/employee-route');
const { createMcpServer } = require('../src/mcp');
const { createService } = require('../src/service');
const { ScriptCache } = require('../src/script-cache');

function snapshot() {
  return { menu: { capturedAt: '2026-12-01T00:00:00Z', items: [
    { nameZh: '员工报销', nameEn: 'Employee Expense', serviceCode: 'expense-entry' },
    { nameZh: '员工报销查询', nameEn: 'Employee Expense Query', serviceCode: 'expense-query' }
  ] }, vpa: { capturedAt: '2026-12-01T01:00:00Z', byBill: { expense: { rows: [
    { bustype: 101, bustypename: 'Travel Expense', bustypecode: 'TRAVEL', isPublish: 1, servicecode: 'expense-entry' },
    { bustype: 102, bustypename: 'Draft Expense', bustypecode: 'DRAFT', isPublish: 0, servicecode: 'expense-entry' },
    { bustype: 103, bustypename: 'Query', bustypecode: 'QUERY', isPublish: 1, servicecode: 'expense-query' }
  ] } } } };
}

test('employee-route metadata uses exact names and published menu links without claiming live access', () => {
  const result = lookupRoute(snapshot(), ' employee expense ');
  assert.deepEqual(result.menus.map(menu => menu.serviceCode), ['expense-entry']);
  assert.deepEqual(result.transactions.map(transaction => transaction.id), [101]);
  assert.equal(result.menuSnapshotAt, '2026-12-01T00:00:00Z');
  assert.equal(result.transactionSnapshotAt, '2026-12-01T01:00:00Z');
  assert.equal(result.source, 'configured_snapshot');
  assert.equal(result.liveVerified, false);
  assert.match(result.next, /不证明当前账号权限/);
  assert.match(result.next, /未收录不等于不存在/);
  assert.deepEqual(lookupRoute(snapshot(), 'Employee').menus, []);
  assert.equal(lookupRoute(snapshot(), '102').transactions[0].published, 0);
});

test('empty valid metadata is distinct from an invalid snapshot or target', () => {
  const empty = lookupRoute({ menu: { items: [] }, vpa: { byBill: {} } }, 'Missing entry');
  assert.deepEqual(empty.menus, []);
  assert.deepEqual(empty.transactions, []);
  assert.equal(empty.liveVerified, false);
  assert.equal(empty.menuSnapshotAt, null);
  for (const invalid of [null, {}, { menu: { items: [null] }, vpa: { byBill: {} } },
    { menu: { items: [] }, vpa: { byBill: { expense: { rows: 'bad' } } } }]) {
    assert.throws(() => lookupRoute(invalid, 'Expense'), error =>
      error.code === 'EMPLOYEE_ROUTE_SNAPSHOT_INVALID' && error.executionStarted === false);
  }
  for (const target of ['', '  ', null]) assert.throws(() => lookupRoute(snapshot(), target),
    error => error.code === 'INVALID_ARGUMENT');
});

test('snapshot file failures have actionable errors without browser execution', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'employee-route-file-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'snapshot.json');
  await assert.rejects(readEmployeeRoute('relative.json', 'Expense'),
    error => error.code === 'EMPLOYEE_ROUTE_SNAPSHOT_INVALID' && error.executionStarted === false);
  await assert.rejects(readEmployeeRoute(file, 'Expense'),
    error => error.code === 'EMPLOYEE_ROUTE_SNAPSHOT_UNAVAILABLE' && error.executionStarted === false);
  fs.writeFileSync(file, '{');
  await assert.rejects(readEmployeeRoute(file, 'Expense'), error => error.code === 'EMPLOYEE_ROUTE_SNAPSHOT_INVALID');
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(snapshot()));
  assert.equal((await readEmployeeRoute(file, 'TRAVEL')).transactions[0].id, 101);
});

test('MCP employee-route checks happen before run creation and bind the requested target to request identity', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'employee-route-mcp-'));
  const file = path.join(directory, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify(snapshot()));
  let dispatched = 0;
  const adapter = { async run() { dispatched++; throw new Error('No browser should run'); },
    async recover() { return null; }, async finish() { return { state: 'succeeded', executionStopped: true }; } };
  const service = createService({ dataDir: path.join(directory, 'data'), egoAdapter: adapter,
    yoncodeCleanup: true, scriptCache: new ScriptCache({ proceduresDir: directory }), startCleanupWorker: () => null });
  const previous = process.env.BROWSER_AI_ASP_MENU_SNAPSHOT;
  process.env.BROWSER_AI_ASP_MENU_SNAPSHOT = file;
  const server = createMcpServer(service);
  if (previous === undefined) delete process.env.BROWSER_AI_ASP_MENU_SNAPSHOT;
  else process.env.BROWSER_AI_ASP_MENU_SNAPSHOT = previous;
  const client = new Client({ name: 'employee-route-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => { await client.close(); await server.close(); service.close();
    fs.rmSync(directory, { recursive: true, force: true }); });
  const args = { requestId: 'entry-lookup', goal: 'Find employee entry',
    url: 'https://global.yonyoucloud.com/', criteria: [], employeeRoute: 'Employee Expense' };
  const call = values => client.callTool({ name: 'run_begin', arguments: values });
  const schema = (await client.listTools()).tools.find(tool => tool.name === 'run_begin').inputSchema;
  assert.ok(schema.properties.employeeRoute);
  for (const invalid of [{ ...args, url: 'https://other.example.test/' }, { ...args, catalog: 'fields' }]) {
    const result = await call(invalid);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.data.code, 'INVALID_ARGUMENT');
    assert.equal(service.store.list('run').length, 0);
  }
  fs.writeFileSync(file, '{}');
  const malformed = await call(args);
  assert.equal(malformed.structuredContent.data.code, 'EMPLOYEE_ROUTE_SNAPSHOT_INVALID');
  assert.equal(service.store.list('run').length, 0);
  fs.writeFileSync(file, JSON.stringify(snapshot()));
  const response = await call(args);
  assert.notEqual(response.isError, true, JSON.stringify(response));
  const result = response.structuredContent.data;
  assert.equal(result.employeeRoute.liveVerified, false);
  assert.equal(result.employeeRoute.inspectPage.arguments.runId, result.runId);
  assert.equal(result.employeeRoute.inspectPage.arguments.purpose, 'observe');
  assert.equal(service.store.list('run').length, 1);
  assert.equal((await call(args)).structuredContent.data.runId, result.runId);
  const conflict = await call({ ...args, employeeRoute: 'TRAVEL' });
  assert.equal(conflict.structuredContent.data.code, 'REQUEST_CONFLICT');
  assert.equal(service.store.list('run').length, 1);
  assert.equal(dispatched, 0);
});
