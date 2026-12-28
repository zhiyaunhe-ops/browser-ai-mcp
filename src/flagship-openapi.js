'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const gateway = require('./flagship-gateway');
const { clientEnv } = require('./client-context');
const { browserBinding } = require('./uat-browser-session');

function mergeCatalog(docs, applications) {
  const entries = new Map();
  for (const { apiId, name, domain, module, group, deprecated } of docs) {
    if (!apiId) throw Error('Missing document ID');
    if (!entries.has(apiId)) entries.set(apiId, { apiId, name, deprecated, groups: [], grants: [] });
    entries.get(apiId).groups.push([domain, module, group]);
  }
  for (const { application, rows } of applications) {
    for (const { apiId, name, path, published, discarded } of rows) {
      if (!apiId) throw Error('Missing grant ID');
      if (!entries.has(apiId)) entries.set(apiId, { apiId, name, groups: [], grants: [] });
      entries.get(apiId).grants.push({ application, path, published, discarded, name });
    }
  }
  return [...entries.values()];
}

function find(catalog, { keyword = '', granted, application, apiId, kind, method, published, offset = 0, limit = 20 }) {
  const requireGrant = granted ?? (application ? true : undefined);
  const items = catalog.items.filter(row => {
    if (kind && row.contract?.kind !== kind) return false;
    if (method && row.contract?.method !== method) return false;
    if (published !== undefined && row.contract?.published !== published) return false;
    if (apiId && row.apiId !== apiId) return false;
    const grants = row.grants.filter(g => !application || g.application === application);
    if (requireGrant !== undefined && Boolean(grants.length) !== requireGrant) return false;
    return [row.name, row.apiId, ...row.groups.flat(), ...grants.map(g => g.path)]
      .some(value => value?.toLowerCase().includes(keyword.toLowerCase()));
  });
  return { ...catalog.summary, matched: items.length, offset, items: items.slice(offset, offset + limit) };
}

function apiScope(service, run) {
  const binding = browserBinding(run.url, run.accountProfileId, clientEnv());
  if (!binding) return;
  const file = path.join(service.store.directory, 'flagship-openapi',
    encodeURIComponent(binding.tenantId) + '_' + encodeURIComponent(binding.userId) + '.json');
  return { binding, file };
}

function register(operations, service) {
  const text = z.string().min(1);
  const optional = text.optional();
  const range = { offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(0).max(500).optional() };
  const moduleUrl = pathToFileURL(require.resolve('../scripts/flagship-api.mjs')).href;
  function add(action, description, fields) {
    const businessTool = 'flagship_api_' + action;
    operations.set(businessTool, { description,
      schema: z.object({ runId: text, ...fields }).strict(),
      method({ runId, ...args }) {
        const run = service.run(runId);
        const scope = apiScope(service, run);
        if (!scope) throw Error('Use a verified UAT browserRole run.');
        const { binding, file } = scope;
        if (action !== 'sync' && !fs.existsSync(file)) throw Error('Run flagship_api_sync for this tenant and identity first.');
        if (action === 'catalog') return find(JSON.parse(fs.readFileSync(file, 'utf8')), args);
        if (action === 'query' || action === 'batch' || action === 'execute') {
          const started = performance.now();
          const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
          const grant = gateway.resolveGrant(catalog, args);
          return gateway.query(service, { started, write: action === 'execute', runId, binding, moduleUrl, profileId: run.profileId,
            revision: catalog.summary.index?.at ?? catalog.summary.asOf }, args, grant);
        }
        const code = 'const api = await import(' + JSON.stringify(moduleUrl) +
          '); return api.perform(page, input);';
        return service.browserRun({ runId, businessTool, profileId: run.profileId,
          requestId: randomUUID(), purpose: 'observe', timeoutMs: 120000, code,
          args: { action, file, binding, ...args } });
      }
    });
  }
  add('sync', 'Refresh the document tree and enabled application grants in a dedicated workbench.', {});
  add('catalog', 'Search synced documentation and actual grants by name, group, path or ID.',
    { keyword: optional, application: optional, granted: z.boolean().optional(), apiId: optional,
      kind: z.enum(['query', 'write', 'unclassified']).optional(), method: z.enum(['GET', 'POST']).optional(),
      published: z.boolean().optional(), ...range });
  add('describe', 'Read the current API definition and nested parameters.', { apiId: text });
  add('index', 'Load live method, body type and operation metadata for every granted API.', {});
  const params = { apiId: text, application: optional, data: z.union([z.record(z.unknown()), z.array(z.unknown())]),
    pathParams: z.record(text).optional(), queryParams: z.record(z.unknown()).optional(),
    files: z.array(z.object({ field: text, name: text, type: text, base64: text }).strict()).optional() };
  const view = { rowsAt: optional, select: z.array(text).min(1).max(50).optional(), groupBy: optional,
    bankInfo: z.boolean().optional().describe('在当前返回页中筛选含非空银行名称或账号的记录，再应用 offset、limit 和 select。'), ...range };
  add('query', 'Read a published query. Put server paging in data; select all needed fields together.', { ...params, ...view });
  add('batch', '同一查询接口的 1–4 组独立 data（如多页），一次核验，按输入顺序返回各组结果。', {
    apiId: text, application: optional, requests: z.array(z.object({
      data: params.data, pathParams: params.pathParams, queryParams: params.queryParams
    }).strict()).min(1).max(4), ...view
  });
  add('execute', 'Execute one authorized operation. Unique requestId per intent. Reconcile unknown results before retrying. Verify independently.',
    { ...params, requestId: text, resolutions: z.array(z.object({ executionId: text, observationId: text, note: text }).strict()).optional() });
}

module.exports = { register, mergeCatalog, find, apiScope };
