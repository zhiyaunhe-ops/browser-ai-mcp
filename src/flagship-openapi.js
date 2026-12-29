'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const gateway = require('./flagship-gateway');
const { find } = require('./flagship-search');
const { readFields, formulaHint, readProjection } = require('./flagship-plan');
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

// Describe stays a definition lookup. Project only the returned copy, never
// the cached definition used by later callers or the gateway.
function describeFields(def, fields, requestOnly) {
  if (requestOnly) {
    const { response, ...metadata } = def;
    const params = [...(def.request || []), ...(def.query || [])];
    // Nested requirements apply only under their own request object.
    const required = params.filter(p => p.required).map(p => p.name);
    return { ...metadata, required };
  }
  if (!fields) return def;
  const { response = [], ...metadata } = def;
  const data = response.find(field => field.name === 'data')?.children;
  const list = data?.find(field => field.name === 'recordList')?.children;
  const root = list ?? data;
  const declared = [], notDeclared = [];
  for (const path of new Set(fields)) {
    let children = root, field;
    for (const name of path.split('.')) {
      field = children?.find(child => child.name === name);
      children = field?.children;
    }
    (field ? declared : notDeclared).push(path);
  }
  return { ...metadata, coverage: { root: list ? 'data.recordList' : 'data', declared, notDeclared } };
}

function apiScope(service, run) {
  const binding = browserBinding(run.url, run.accountProfileId, clientEnv());
  if (!binding) return;
  const file = path.join(service.store.directory, 'flagship-openapi',
    encodeURIComponent(binding.tenantId) + '_' + encodeURIComponent(binding.userId) + '.json');
  return { binding, file };
}

function register(operations, service, formula) {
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
        if (action === 'query' || action === 'read' || action === 'batch' || action === 'execute') {
          if (args.formulaFallback && (!formula.schema.shape.fields.safeParse(args.select).success ||
              args.groupBy || args.bankInfo || args.offset || args.limit === 0 || !args.formulaFallback.value.trim())) {
            throw Object.assign(Error('公式补查仅用于单条明细，需非空键值和 1–12 个普通或点号字段，不支持分组、筛选、偏移或结构预览。'),
              { code: 'INVALID_ARGUMENT' });
          }
          const started = performance.now();
          const catalog = loadCatalog(file);
          const item = catalog.items.find(row => row.apiId === args.apiId);
          const grant = gateway.resolveGrant(catalog, args);
          if (action === 'read' && item.deprecated) throw Error('API is deprecated.');
          const hint = action === 'read' && !args.formulaUri && Object.keys(args.where || {}).length &&
            formulaHint(run.scriptContext?.intent || run.goal);
          const plan = action === 'read' ? { ...args, ...(hint && { hint: { ...hint, runId } }) } : undefined;
          const reply = await gateway.query(service, { started, plan, write: action === 'execute', runId, binding, moduleUrl, profileId: run.profileId,
            readFormula: formula.method, revision: catalog.summary.index?.at ?? catalog.summary.asOf, indexedContract: item?.contract }, args, grant);
          return plan ? readProjection(reply, service.store) : reply;
        }
        if (action === 'describe') {
          if (args.requestOnly && args.responseFields) throw Error('Choose requestOnly or responseFields.');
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
          function describeResult(cached) {
            const definitions = ids.map(id => describeFields(hits.get(id), args.responseFields, args.requestOnly));
            const payload = args.apiIds?.length ? { definitions } : definitions[0];
            return { ...payload, cached, timings: { cached, totalMs: Math.round(performance.now() - started) } };
          }
          if (!missing.length) {
            const defs = ids.map(id => hits.get(id));
            primeDescribed(catalog, binding, revision, defs);
            return describeResult(true);
          }
          const code = 'const api = await import(' + JSON.stringify(moduleUrl) +
            '); return api.perform(page, input);';
          const fetchArgs = missing.length === 1 && !args.apiIds?.length
            ? { action, file, binding, apiId: missing[0] }
            : { action, file, binding, apiIds: missing };
          const reply = await service.browserRun({ runId, businessTool, profileId: run.profileId,
            requestId: randomUUID(), purpose: 'observe', timeoutMs: 120000, code, args: fetchArgs }, { waitMs: 30000 });
          if (reply?.state === 'succeeded' && reply.result) {
            // browserRun returns a 14k preview for large batches. Project the
            // original observation before exposing or caching any definitions.
            const result = reply.result.truncated
              ? service.store.get('execution', reply.executionId).result
              : reply.result;
            const fetched = result.definitions ?? [result];
            if (fetched.length !== missing.length || missing.some(id => !fetched.some(def => def.apiId === id))) {
              throw Object.assign(Error('接口定义未返回完整，按原 executionId 核对：' + reply.executionId),
                { code: 'INCOMPLETE_DEFINITIONS', runId });
            }
            const until = Date.now() + DESCRIBE_TTL_MS;
            for (const def of fetched) {
              describeCache.set(keyOf(def.apiId), { def, until });
              hits.set(def.apiId, def);
            }
            primeDescribed(catalog, binding, revision, fetched);
            return { ...reply, result: describeResult(false) };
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
  add('catalog', 'Search synced documentation and actual grants by name, group, path or ID. Combine object and action, e.g. 客户详情 or 部门 列表. Compare candidates with describe({apiIds,responseFields}).',
    { keyword: optional, application: optional, granted: z.boolean().optional(), apiId: optional,
      kind: z.enum(['query', 'write', 'unclassified']).optional(), method: z.enum(['GET', 'POST']).optional(),
      published: z.boolean().optional(), ...range });
  add('describe', 'Read live API definition(s) and nested parameters. Pass apiId for one API or apiIds (1-6) to inspect multiple candidates in parallel; caches definitions and primes read queries.',
    { apiId: optional, apiIds: z.array(text).min(1).max(6).optional(),
      requestOnly: z.boolean().optional().describe('只问路径、入参和必填项时传 true，省略响应树。'),
      responseFields: z.array(text).min(1).max(50).optional().describe(
        '只对比目标字段时传相对 data.recordList 或 data 的路径，返回 coverage 而非完整响应树。未声明不等于实际不返回。') });
  add('index', 'Load live method, body type and operation metadata for every granted API.', {});
  add('read', '按已授权的 apiId 一次查数。提供 select、精确 where 和 limit；自动核对定义、组装嵌套入参与分页。不要传 data。', {
    apiId: text, application: optional, ...readFields
  });
  const params = { apiId: text, application: optional, data: z.union([z.record(z.unknown()), z.array(z.unknown())]),
    pathParams: z.record(text).optional(), queryParams: z.record(z.unknown()).optional(),
    files: z.array(z.object({ field: text, name: text, type: text, base64: text }).strict()).optional() };
  const view = { rowsAt: optional, select: z.array(text).min(1).max(50).optional(), groupBy: optional,
    bankInfo: z.boolean().optional().describe('在当前返回页中筛选含非空银行名称或账号的记录，再应用 offset、limit 和 select。'), ...range };
  add('query', 'Read a published query. Put server paging in data; select all needed fields together.', {
    ...params, ...view,
    formulaFallback: formula.schema.pick({ uri: true, key: true, value: true }).optional().describe(
      '单条明细已知对象全名、唯一键及值时可选。仅对匹配记录补查 select 中未返回的字段（1–12 个同名字段或点号路径）。rows 为接口值，formula.results 为公式原始回执。')
  });
  add('batch', '同一查询接口的 1–4 组独立 data（如多页），一次核验，按输入顺序返回各组结果。', {
    apiId: text, application: optional, requests: z.array(z.object({
      data: params.data, pathParams: params.pathParams, queryParams: params.queryParams
    }).strict()).min(1).max(4), ...view
  });
  add('execute', 'Execute one authorized operation. Unique requestId per intent. Reconcile unknown results before retrying. Verify independently.',
    { ...params, requestId: text, resolutions: z.array(z.object({ executionId: text, observationId: text, note: text }).strict()).optional() });
}

module.exports = { register, mergeCatalog, find, apiScope, loadCatalog };
