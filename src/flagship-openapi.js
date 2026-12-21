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

function find(catalog, { keyword = '', granted, application, apiId, offset = 0, limit = 20 }) {
  const requireGrant = granted ?? (application ? true : undefined);
  const items = catalog.items.filter(row => {
    if (apiId && row.apiId !== apiId) return false;
    const grants = row.grants.filter(g => !application || g.application === application);
    if (requireGrant !== undefined && Boolean(grants.length) !== requireGrant) return false;
    return [row.name, row.apiId, ...row.groups.flat(), ...grants.map(g => g.path)]
      .some(value => value?.toLowerCase().includes(keyword.toLowerCase()));
  });
  return { ...catalog.summary, matched: items.length, offset, items: items.slice(offset, offset + limit) };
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
        const binding = browserBinding(run.url, run.accountProfileId, clientEnv());
        if (!binding) throw Error('Use a verified UAT browserRole run.');
        const file = path.join(service.store.directory, 'flagship-openapi',
          encodeURIComponent(binding.tenantId) + '_' + encodeURIComponent(binding.userId) + '.json');
        if (action !== 'sync' && !fs.existsSync(file)) throw Error('Run flagship_api_sync for this tenant and identity first.');
        if (action === 'catalog') return find(JSON.parse(fs.readFileSync(file, 'utf8')), args);
        if (action === 'query') {
          const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
          const grant = gateway.resolveGrant(catalog, args);
          return gateway.query(service, { runId, binding, moduleUrl, profileId: run.profileId,
            revision: catalog.summary.asOf }, args, grant);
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
    { keyword: optional, application: optional, granted: z.boolean().optional(), apiId: optional, ...range });
  add('describe', 'Read the current API definition and nested parameters.', { apiId: text });
  add('query', 'Read a published list/query API directly through the application gateway. Server paging goes in data. Use rowsAt relative to data.',
    { apiId: text, application: optional, data: z.record(z.unknown()), rowsAt: optional,
      select: z.array(text).min(1).max(50).optional(), groupBy: optional, ...range });
}

module.exports = { register, mergeCatalog, find };
