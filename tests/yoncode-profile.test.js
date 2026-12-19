'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

test('the YonCode stdio entry discovers operations without duplicating their signatures', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yoncode-profile-'));
  const client = new Client({ name: 'profile-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [require.resolve('../src/mcp'), '--tools', 'execution', '--yoncode', '--data-dir', directory],
      env: { ...process.env, BROWSER_AI_PROCEDURES_DIR: directory }, stderr: 'pipe'
    }));
    const { tools } = await client.listTools();
    const names = tools.map(tool => tool.name);
    assert(names.includes('product_tools') && !names.includes('yonbuilder_field_get') && !names.includes('asp_workbench_open_node'));
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert(!result.isError, result.structuredContent.data.message);
      return result.structuredContent.data;
    };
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
