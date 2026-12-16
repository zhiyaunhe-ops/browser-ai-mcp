'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer } = require('../src/mcp');
const { createService } = require('../src/service');

async function setup(t, { required = false, ambiguous = false, yoncodeCleanup = false, properties, identityOverrides = {}, verifyOverrides = {} } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'asp-template-test-'));
  let next = 0;
  const calls = [];
  const identity = { templateId: 'template-1', templateName: 'General', transactionType: 'Travel', field: 'department', fieldName: 'Department', ...identityOverrides };
  const adapter = {
    async run(options) {
      const step = options.code.match(/workflow\.(locateModel|updateModel|verifyModel|locate|update|verify)\(/)[1];
      calls.push({ step, purpose: options.purpose });
      let result;
      if (step === 'locateModel') result = { ...identity, nid: 'node-1', designerUrl: 'https://example.test/designer', pageLabel: 'p1', properties, matches: true };
      if (step === 'verifyModel') result = { ...identity, nid: 'node-1', properties, matches: true };
      if (step === 'locate') result = ambiguous
        ? { status: 'ambiguous_template', candidates: [{ templateId: 'template-1' }, { templateId: 'template-2' }] }
        : { ...identity, required, designerUrl: 'https://example.test/designer', pageLabel: 'p1' };
      if (step === 'update') { required = options.args.desired; result = { changed: true }; }
      if (step === 'verify') result = { ...identity, required, ...verifyOverrides };
      return { state: 'succeeded', result, spaceId: 41, executionStopped: true };
    },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; },
  };
  const service = createService({ dataDir: directory, yoncodeCleanup, egoAdapter: adapter, idFactory: () => `id-${++next}`, waitMs: 5 });
  const server = createMcpServer(service);
  const client = new Client({ name: 'asp-template-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => { await client.close(); await server.close(); service.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { client, calls, service };
}

const args = { requestId: 'request-1', templateId: 'template-1', field: 'department', changes: { required: true } };
test('UDF inspection and stale preconditions never open an update round', async t => {
  const { updateTemplateField } = require('../src/asp-template');
  const identity = { field: 'vdef5', fieldScope: 'header', fieldId: 'slot-5' };
  const { service, calls } = await setup(t, { identityOverrides: { ...identity, values: { bShowIt: false } } });
  const input = { ...args, ...identity, changes: { visible: true }, domain_tag: '超级版和旗舰版' };
  const result = await updateTemplateField(service, input, { preview: true, before: {} });
  assert.deepEqual(result.before, { bShowIt: false });
  await assert.rejects(updateTemplateField(service, { ...input, requestId: 'stale' },
    { preview: false, before: { bShowIt: true } }), /changed/);
  assert.deepEqual(calls.map(c => c.step), ['locateModel', 'locateModel']);
});
async function update(client) {
  const response = await client.callTool({ name: 'asp_ui_template_update_field', arguments: args });
  assert.notEqual(response.isError, true, JSON.stringify(response.structuredContent));
  return response.structuredContent.data;
}

test('MCP updates the field, independently reads it back, and does not rewrite on retry', async t => {
  const { client, calls } = await setup(t);
  const result = await update(client);
  assert.equal(result.status, 'updated');
  assert.equal(result.designerUrl, 'https://example.test/designer');
  assert.equal(result.before, false);
  assert.equal(result.after, true);
  assert.equal(result.verified, true);
  assert.ok(result.observationId);
  assert.deepEqual(calls, [
    { step: 'locate', purpose: 'observe' },
    { step: 'update', purpose: 'execute' },
    { step: 'verify', purpose: 'observe' },
  ]);
  assert.deepEqual(await update(client), result);
  assert.equal(calls.filter(call => call.step === 'update').length, 1);
});

test('MCP skips the write when the field already has the requested value', async t => {
  const { client, calls } = await setup(t, { required: true });
  const result = await update(client);
  assert.equal(result.status, 'already_set');
  assert.equal(result.verified, true);
  assert.equal(result.before, true);
  assert.equal(result.after, true);
  assert.deepEqual(calls.map(call => call.step), ['locate', 'verify']);
});

test('MCP returns candidates and does not write when the target is ambiguous', async t => {
  const { client, calls, service } = await setup(t, { ambiguous: true, yoncodeCleanup: true });
  const outer = service.begin({ requestId: 'catalog', url: 'https://example.test', profileId: 'Profile 2', goal: '模板', domain_tag: '超级版和旗舰版', criteria: [] });
  const response = await client.callTool({ name: 'product_tools', arguments: { runId: outer.runId, action: 'template', operation: 'asp_ui_template_update_field', args } });
  const result = response.structuredContent.data;
  assert.equal(result.status, 'ambiguous_template', JSON.stringify(result));
  assert.ok(service.store.get('run', result.runId).cleanup.dueAt > 0);
  assert.equal(service.run(result.runId).profileId, 'Profile 2');
  const conflict = await client.callTool({ name: 'product_tools', arguments: { runId: outer.runId,
    action: 'template', operation: 'asp_ui_template_update_field', args: { ...args, profileId: 'Profile 4' } } });
  assert.equal(conflict.structuredContent.data.code, 'PROFILE_MISMATCH');
  assert.equal(result.candidates.length, 2);
  assert.deepEqual(calls.map(call => call.step), ['locate']);
});

test('MCP requires the dedicated formula parameter and performs no write for properties.formula', async t => {
  const { client, calls } = await setup(t);
  const response = await client.callTool({ name: 'asp_ui_template_update_field', arguments: {
    ...args, changes: { properties: { formula: '1 + 1' } },
  } });
  assert.equal(response.isError, true);
  assert.match(response.structuredContent.data.message, /changes\.formula/);
  assert.deepEqual(calls, []);
});


test('MCP inspect returns the complete large property list without a write', async t => {
  const properties = Array.from({ length: 250 }, (_, index) => ({
    code: `property-${index}`, name: `属性 ${index}`, value: 'x'.repeat(80), disabled: false,
  }));
  const { client, calls } = await setup(t, { properties });
  const response = await client.callTool({ name: 'asp_ui_template_update_field', arguments: { ...args, changes: {} } });
  assert.notEqual(response.isError, true, JSON.stringify(response.structuredContent));
  const result = response.structuredContent.data;
  assert.equal(result.status, 'inspected');
  assert.deepEqual(result.properties, properties);
  assert.deepEqual(calls.map(call => call.step), ['locateModel', 'verifyModel']);
});


test('MCP rejects reuse of a request ID for a different document without another write', async t => {
  const { client, calls } = await setup(t);
  const first = await client.callTool({ name: 'asp_ui_template_update_field', arguments: { ...args, documentName: 'Purchase order' } });
  assert.notEqual(first.isError, true, JSON.stringify(first.structuredContent));
  const second = await client.callTool({ name: 'asp_ui_template_update_field', arguments: { ...args, documentName: 'Sales order' } });
  assert.equal(second.isError, true);
  assert.match(JSON.stringify(second.structuredContent), /REQUEST_CONFLICT|different payload/i);
  assert.equal(calls.filter(call => call.step === 'update').length, 1);
});


test('MCP readback uses stable field ID across node changes and rejects another field ID', async t => {
  for (const [verifyOverrides, verified] of [
    [{ nid: 'new-node', fieldId: 'stable-id' }, true],
    [{ nid: 'node-1', fieldId: 'other-id' }, false],
  ]) {
    const { client } = await setup(t, { identityOverrides: { nid: 'node-1', fieldId: 'stable-id' }, verifyOverrides });
    const response = await client.callTool({ name: 'asp_ui_template_update_field', arguments: args });
    assert.notEqual(response.isError, true, JSON.stringify(response.structuredContent));
    assert.equal(response.structuredContent.data.verified, verified);
  }
});
