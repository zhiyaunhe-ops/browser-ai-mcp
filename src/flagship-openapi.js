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

const catalogCache = new Map();
const describeCache = new Map();
const DESCRIBE_TTL_MS = 5 * 60 * 1000;

function loadCatalog(file) {
  const stat = fs.statSync(file);
  const hit = catalogCache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.data;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  catalogCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
  return data;
}

const BILINGUAL_ALIASES = [
  ['客户', ['customer', 'merchant']],
  ['供应商', ['supplier', 'vendor']],
  ['员工', ['employee', 'staff']],
  ['部门', ['department', 'dept', 'admindept']],
  ['物料', ['material', 'product']],
  ['报销', ['expense', 'rbsm', 'reimburse', 'billmanage']],
  ['差旅', ['travel']],
  ['借款', ['loan']],
  ['还款', ['return', 'refund']],
  ['付款', ['pay', 'payment']],
  ['收款', ['rec', 'receipt']],
  ['应收', ['receivable', 'ar']],
  ['应付', ['payable', 'ap']],
  ['审批', ['approve', 'audit', 'task', 'workflow', 'proc']],
  ['审核', ['audit', 'approve']],
  ['退回', ['reject', 'return', 'withdraw']],
  ['驳回', ['reject', 'return']],
  ['状态', ['status', 'state', 'stop', 'enable', 'disable', 'hiden']],
  ['修改', ['update', 'modify', 'change', 'save', 'edit']],
  ['更新', ['update', 'modify', 'save']],
  ['启用', ['enable', 'unstop', 'activate']],
  ['停用', ['disable', 'stop', 'deactivate']],
  ['删除', ['delete', 'remove']],
  ['银行', ['bank', 'financial']],
  ['角色', ['role']],
  ['业务单元', ['orgunit', 'funcorg']],
  ['组织', ['org', 'orgunit', 'dept']],
  ['费用项目', ['expenseitem']],
  ['单据', ['bill', 'document', 'billmanage']],
  ['历史', ['historic', 'history']],
  ['预测', ['forecast', 'predict']],
  ['批量', ['batch', 'bulk']],
  ['列表', ['list', 'page', 'query']],
  ['查询', ['query', 'inquiry', 'list', 'get', 'search']]
];

function tokenVariants(token) {
  const lower = token.toLowerCase();
  const variants = new Set([lower]);
  for (const [zh, enList] of BILINGUAL_ALIASES) {
    if (lower.includes(zh)) {
      for (const en of enList) variants.add(en);
    }
  }
  return [...variants];
}

function find(catalog, { keyword = '', granted, application, apiId, kind, method, published, offset = 0, limit = 20 }) {
  const requireGrant = granted ?? (application ? true : undefined);
  const tokens = keyword.trim() ? keyword.trim().split(/\s+/).map(tokenVariants) : [];
  const items = catalog.items.filter(row => {
    if (kind && row.contract?.kind !== kind) return false;
    if (method && row.contract?.method !== method) return false;
    if (published !== undefined && row.contract?.published !== published) return false;
    if (apiId && row.apiId !== apiId) return false;
    const grants = row.grants.filter(g => !application || g.application === application);
    if (requireGrant !== undefined && Boolean(grants.length) !== requireGrant) return false;
    if (!tokens.length) return true;
    const haystack = [row.name, row.apiId, ...row.groups.flat(), ...grants.map(g => g.path)]
      .filter(Boolean).join(' ').toLowerCase();
    return tokens.every(variants => variants.some(v => haystack.includes(v)));
  });
  items.sort((a, b) => {
    const aCopy = /_copy\b/i.test(a.name || '') ? 1 : 0;
    const bCopy = /_copy\b/i.test(b.name || '') ? 1 : 0;
    if (aCopy !== bCopy) return aCopy - bCopy;
    const aGranted = a.grants?.length ? 0 : 1;
    const bGranted = b.grants?.length ? 0 : 1;
    return aGranted - bGranted;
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
  function primeDescribed(catalog, binding, revision, defs) {
    for (const def of defs) {
      if (!def?.apiId) continue;
      const item = catalog.items.find(row => row.apiId === def.apiId);
      if (!item?.grants?.length) continue;
      for (const g of item.grants) {
        if (g.published && !g.discarded && g.path === def.path) {
          gateway.rememberDefinition({ binding, application: g.application, revision, apiId: def.apiId, path: g.path }, def);
        }
      }
    }
  }
  function add(action, description, fields) {
    const businessTool = 'flagship_api_' + action;
    operations.set(businessTool, { description,
      schema: z.object({ runId: text, ...fields }).strict(),
      async method({ runId, ...args }) {
        const run = service.run(runId);
        const scope = apiScope(service, run);
        if (!scope) throw Error('Use a verified UAT browserRole run.');
        const { binding, file } = scope;
        if (action !== 'sync' && !fs.existsSync(file)) throw Error('Run flagship_api_sync for this tenant and identity first.');
        if (action === 'catalog') return find(loadCatalog(file), args);
        if (action === 'query' || action === 'batch' || action === 'execute') {
          const started = performance.now();
          const catalog = loadCatalog(file);
          const item = catalog.items.find(row => row.apiId === args.apiId);
          const grant = gateway.resolveGrant(catalog, args);
          return gateway.query(service, { started, write: action === 'execute', runId, binding, moduleUrl, profileId: run.profileId,
            revision: catalog.summary.index?.at ?? catalog.summary.asOf, indexedContract: item?.contract }, args, grant);
        }
        if (action === 'describe') {
          const started = performance.now();
          const ids = args.apiIds?.length ? [...new Set(args.apiIds)] : args.apiId ? [args.apiId] : [];
          if (!ids.length) throw Error('Provide apiId or apiIds.');
          const catalog = loadCatalog(file);
          const revision = catalog.summary.index?.at ?? catalog.summary.asOf;
          const now = Date.now();
          const keyOf = id => JSON.stringify([binding.tenantId, binding.userId, revision, id]);
          const hits = new Map();
          const missing = [];
          for (const id of ids) {
            const entry = describeCache.get(keyOf(id));
            if (entry && entry.until > now) hits.set(id, entry.def);
            else missing.push(id);
          }
          if (!missing.length) {
            const defs = ids.map(id => hits.get(id));
            primeDescribed(catalog, binding, revision, defs);
            const totalMs = Math.round(performance.now() - started);
            return args.apiIds?.length
              ? { definitions: defs, cached: true, timings: { cached: true, totalMs } }
              : { ...defs[0], cached: true, timings: { cached: true, totalMs } };
          }
          const code = 'const api = await import(' + JSON.stringify(moduleUrl) +
            '); return api.perform(page, input);';
          const fetchArgs = missing.length === 1 && !args.apiIds?.length
            ? { action, file, binding, apiId: missing[0] }
            : { action, file, binding, apiIds: missing };
          const reply = await service.browserRun({ runId, businessTool, profileId: run.profileId,
            requestId: randomUUID(), purpose: 'observe', timeoutMs: 120000, code, args: fetchArgs }, { waitMs: 30000 });
          if (reply?.state === 'succeeded' && reply.result) {
            const fetched = Array.isArray(reply.result.definitions) ? reply.result.definitions : [reply.result];
            const until = Date.now() + DESCRIBE_TTL_MS;
            for (const def of fetched) {
              if (def?.apiId) {
                describeCache.set(keyOf(def.apiId), { def, until });
                hits.set(def.apiId, def);
              }
            }
            primeDescribed(catalog, binding, revision, fetched);
            const ordered = ids.map(id => hits.get(id)).filter(Boolean);
            const totalMs = Math.round(performance.now() - started);
            return args.apiIds?.length
              ? { ...reply, result: { definitions: ordered, cached: false, timings: { cached: false, totalMs } } }
              : { ...reply, result: { ...ordered[0], cached: false, timings: { cached: false, totalMs } } };
          }
          return reply;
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
  add('catalog', 'Search synced documentation and actual grants by name, group, path or ID. Supports multi-word and Chinese-to-English keyword matching.',
    { keyword: optional, application: optional, granted: z.boolean().optional(), apiId: optional,
      kind: z.enum(['query', 'write', 'unclassified']).optional(), method: z.enum(['GET', 'POST']).optional(),
      published: z.boolean().optional(), ...range });
  add('describe', 'Read live API definition(s) and nested parameters. Pass apiId for one API or apiIds (1-6) to inspect multiple candidates in parallel; caches definitions and primes read queries.',
    { apiId: optional, apiIds: z.array(text).min(1).max(6).optional() });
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

module.exports = { register, mergeCatalog, find, apiScope, loadCatalog };
