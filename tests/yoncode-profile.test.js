'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

for (const profile of ['query', 'query-direct']) test(`the ${profile} stdio profile does not open the business database`, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'query-only-'));
  const client = new Client({ name: 'query-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [require.resolve('../src/mcp'), '--tools', profile, '--yoncode', '--data-dir', directory]
    }));
    const response = await client.callTool(profile === 'query' ?
      { name: 'product_query', arguments: { goal: '交互规则' } } :
      { name: 'lookup_interaction_rule', arguments: {} });
    assert.equal(response.structuredContent.data.action, 'rule');
    assert.deepEqual(await fs.readdir(directory), []);
  } finally {
    await client.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('the YonCode stdio entry discovers operations without duplicating their signatures', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yoncode-profile-'));
  const client = new Client({ name: 'profile-test', version: '1' });
  try {
    const file = path.join(directory, 'sites.env');
    await fs.writeFile(file, 'ASP_BIP_UAT_URL=https://erp.example.test/\n');
    await fs.writeFile(path.join(directory, 'edition-sites.json'), JSON.stringify({
      flagship: 'https://other.example.test/', advanced: 'https://other.example.test/nccloud/'
    }));
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [require.resolve('../src/mcp'), '--tools', 'execution', '--yoncode', '--data-dir', directory],
      env: { ...process.env, BROWSER_AI_PROCEDURES_DIR: directory,
        BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify({ file, baseUrl: 'https://global.yonyoucloud.com' }) }, stderr: 'pipe'
    }));
    const { tools } = await client.listTools();
    const names = tools.map(tool => tool.name);
    assert(names.includes('product_tools') && !names.includes('yonbuilder_field_get') && !names.includes('asp_workbench_open_node'));
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert(!result.isError, result.structuredContent.data.message);
      return result.structuredContent.data;
    };
    const defaultRun = await call('run_begin', { goal: '只查字段修改入口' });
    assert.equal(defaultRun.domain_tag, '超级版和旗舰版');
    assert.equal(defaultRun.url, 'https://global.yonyoucloud.com/');
    assert.equal(defaultRun.catalogLookup.arguments.action, 'fields');
    assert.doesNotMatch(JSON.stringify(defaultRun), /ncc_|premium-readbacks/);
    assert.equal((await call('memory_search', { goal: '回读配置' })).domain_tag, defaultRun.domain_tag);
    assert.equal((await call('memory_search', { goal: '高级版期初余额' })).domain_tag, '高级版');
    assert.equal((await call('memory_search', { goal: '', url: 'https://other.example.test/a' })).domain, 'other.example.test');
    const invalidUrl = await client.callTool({ name: 'memory_search', arguments: { goal: '', url: 'not a url' } });
    assert.ok(invalidUrl.isError);
    const other = await call('run_begin', { goal: '只查应付单修改接口定义', domain_tag: 'NC Cloud' });
    assert.equal(other.domain_tag, '高级版');
    assert.equal(other.url, 'https://erp.example.test/');
    assert.equal(other.catalogLookup.arguments.action, 'ncc_openapi');
    assert.doesNotMatch(JSON.stringify(other), /yonbuilder_|config_sync|config_ide|employeeRoute|sites\.env/);
    const inlineMismatch = await call('run_begin', { goal: '只查工具入口', url: 'https://erp.example.test/nccloud/',
      catalog: 'fields' });
    assert.equal(inlineMismatch.lookupResult, undefined);
    const advancedActions = ['api_release', 'ncc_config', 'ncc_core', 'ncc_master', 'ncc_openapi', 'ncc_opening'];
    assert.deepEqual(inlineMismatch.editionRoute.productToolActions.toSorted(), advancedActions);
    assert.deepEqual(inlineMismatch.editionRoute.operations.api_release, ['openapi_release']);
    const apiOnly = { goal: '高级版只查应付单接口定义，不打开网页', domain_tag: '高级版' };
    const apiCatalog = await call('run_begin', { ...apiOnly, catalog: 'ncc_openapi' });
    assert.deepEqual(apiCatalog.lookupResult, await call('product_tools', {
      runId: apiCatalog.runId, action: 'ncc_openapi' }));
    const restricted = await call('run_begin', { ...apiOnly, catalog: 'ncc_core' });
    assert.equal(restricted.lookupResult, undefined);
    assert.deepEqual(restricted.editionRoute.productToolActions, ['ncc_openapi']);
    const [advanced, fields, wrong] = await Promise.all([
      call('product_tools', { runId: other.runId, specialist: 'workflow' }),
      call('product_tools', defaultRun.catalogLookup.arguments),
      call('product_tools', { runId: other.runId, action: 'fields' })
    ]);
    assert.deepEqual(advanced.actions.toSorted(), advancedActions);
    assert.doesNotMatch(JSON.stringify(advanced), /yonbuilder_|config_sync/);
    assert.deepEqual(wrong.operations, []);
    assert.equal(fields.operations[0].operation, 'yonbuilder_field_get');
    const natural = await call('run_begin', { goal: '请在高级版 UAT 查应收单返回行数，不打开网页' });
    assert.equal(natural.domain_tag, '高级版');
    assert.equal(natural.editionRoute.action, 'ncc_openapi');
    assert.equal(natural.editionRoute.start.arguments.operation, 'ncc_api_bills');
    assert.equal(natural.editionRoute.start.arguments.args.kind, 'ar');
    assert.equal(natural.editionRoute.start.arguments.args.limit, 0);
    assert.deepEqual(natural.editionRoute.productToolActions, ['ncc_openapi']);
    assert.deepEqual(natural.scriptCache.availableProcedures, []);
    const apiRun = { runId: natural.runId };
    assert.deepEqual((await call('product_tools', apiRun)).actions, ['ncc_openapi']);
    assert.deepEqual((await call('product_tools', { ...apiRun, action: 'ncc_core' })).operations, []);
    for (const [name, input] of [
      ['product_tools', { operation: 'ncc_session_check', args: {} }],
      ['browser_run', { purpose: 'observe', code: 'return true;' }]
    ]) {
      const blocked = await client.callTool({ name, arguments: { ...apiRun, ...input } });
      assert.equal(blocked.structuredContent.data.code, 'INVALID_ARGUMENT');
    }
    assert.equal((await call('run_get', { ...apiRun, view: 'status' })).executionCount, 0);
    const misplaced = await client.callTool({ name: 'product_tools', arguments: {
      runId: natural.runId, operation: 'ncc_api_find', keyword: '应收单' } });
    assert.ok(misplaced.isError);
    assert.match(misplaced.content[0].text, /args/);
    const negative = await call('run_begin', { goal: '不使用高级版，查字段读取入口' });
    assert.equal(negative.domain_tag, defaultRun.domain_tag);
    const next = await call('run_begin', { goal: '只查入口' });
    assert.equal(next.domain_tag, defaultRun.domain_tag);
    const begin = { requestId: 'catalog', goal: '只查字段修改入口', url: 'https://example.test', domain_tag: '超级版和旗舰版', criteria: [] };
    const first = await call('run_begin', begin);
    assert.equal(first.lookupResult, undefined);
    const inline = await call('run_begin', { ...begin, requestId: 'explicit', catalog: 'fields' });
    assert.deepEqual(inline.lookupResult, await call('product_tools', { runId: inline.runId, action: 'fields' }));
    const rules = await call('product_tools', { runId: first.runId, action: 'rule' });
    assert(rules.operations.some(op => op.operation === 'yonbuilder_interaction_rule_get'));
    const workbench = await call('product_tools', { runId: first.runId, action: 'workbench' });
    for (const opName of ['asp_workbench_open_node', 'asp_workbench_query_templates', 'asp_workbench_query_general_applications']) {
      assert(workbench.operations.some(op => op.operation === opName), `missing ${opName} in product_tools(action:"workbench")`);
    }
    const template = await call('product_tools', { runId: first.runId, action: 'template' });
    for (const opName of ['asp_ui_template_update_field', 'asp_ui_template_verify_batch']) {
      assert(template.operations.some(op => op.operation === opName), `missing ${opName} in product_tools(action:"template")`);
    }
    const profiled = await call('run_begin', { requestId: 'profile-default-criteria', goal: '旗舰版/超级版 profile1 校验', url: 'https://example.test', domain_tag: '超级版和旗舰版', profileId: 'profile1' });
    assert.equal(profiled.profileId, 'Profile 1');
    assert.deepEqual(profiled.criteria, []);
    const workflow = await call('product_tools', { runId: first.runId, specialist: 'workflow' });
    assert.deepEqual(workflow.cliDiscovery.argv, ['workflow', '--help']);
    assert.equal(workflow.productOperation.operation, 'yonbuilder_cli');
    const forecast = await call('run_begin', { ...begin, requestId: 'predict', goal: '预测本单审批路线' });
    assert.deepEqual(forecast.scriptCache.routes[0].productOperation,
      { action: 'workflow', operation: 'workflow_bill_predict' });
    const catalog = await call('product_tools', { runId: forecast.runId, action: 'workflow' });
    assert(catalog.operations.find(op => op.operation === 'workflow_bill_predict').inputSchema.required.includes('billNo'));
    assert.equal((await call('run_begin', { ...begin, goal: 'ASP 费控', requestId: 'known-edition', domain_tag: '高级版' })).domain_tag, '超级版和旗舰版');
    const portal = await call('run_begin', { ...begin, goal: 'ASP 费控', requestId: 'known-advanced-portal',
      domain_tag: '高级版', url: 'https://erp.example.test/yonbip/resources/workbench/public/common/main/index.html' });
    assert.equal(portal.domain_tag, '高级版');
    assert.ok(portal.editionRoute.productToolActions.includes('ncc_openapi'));
  } finally {
    await client.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
