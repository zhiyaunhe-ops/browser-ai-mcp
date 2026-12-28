'use strict';

const fs = require('node:fs');
const path = require('node:path');

const fail = (code, message) => Object.assign(new Error(message), { code });
const kinds = ['query', 'create', 'update', 'save', 'delete', 'submit', 'withdraw',
  'approve', 'validate', 'import', 'assign', 'process'];
const levels = ['domain', 'module', 'object', 'operation'];
const identifier = /^[\w-]+$/;
const route = /^\/nccloud\/api\/[\w-]+(?:\/[\w-]+)+$/;
const metadata = /^\/nccloud\/api\/opm\/category\/(?:getAPICategories|getApisById|getDetailAPIInfo)$/;
const invalid = () => fail('NCC_API_INVALID_CATALOG', '站点、接口主键或已保存的关联与目录不一致，请重新核对原应用。');

function readJson(file, missing) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' && missing) throw fail('NCC_API_UNBOUND', missing);
    throw invalid();
  }
}

function validRoute(api) {
  return api && typeof api.code === 'string' && identifier.test(api.code) &&
    typeof api.name === 'string' && api.name && api.method === 'POST' && route.test(api.uri);
}

// Discovery is a superset, not an authorization list. Join the separate
// application readbacks to the registry; never resolve a grant by code alone.
function operationsFor(directory, queries) {
  const { origin } = queries;
  const dir = path.join(directory, 'ncc-openapi', 'catalog', encodeURIComponent(origin));
  const index = readJson(path.join(dir, 'index.json'), '本站尚未安装分级目录。已绑定的只读查询仍可用 ncc_api_find。');
  const { apis, total, application, grants, asOf, exchangeAccount } = index || {};
  if (index?.origin !== origin || index.active !== true || !identifier.test(application || '') ||
      queries.application === application || !Array.isArray(apis) || total !== apis.length ||
      !Array.isArray(grants) || index.granted !== grants.length) throw invalid();

  const byId = new Map();
  const queryRoutes = new Map(queries.apis.map(q => [q.uri, q]));
  const bound = new Set();
  for (const api of apis) {
    if (!validRoute(api) || !identifier.test(api.id || '') || byId.has(api.id) || !kinds.includes(api.kind) ||
        !Array.isArray(api.group) || api.group.length !== 3 ||
        api.group.some(label => typeof label !== 'string' || !/^[\w-]+ .+/.test(label))) throw invalid();
    const entry = { ...api, application: null, operation: null };
    const query = queryRoutes.get(api.uri);
    if (query && query.code === api.code && query.name === api.name && (!query.id || query.id === api.id)) {
      if (api.kind !== 'query' || bound.has(api.uri)) throw invalid();
      bound.add(api.uri);
      entry.application = queries.application;
      entry.operation = 'ncc_api_query';
    }
    byId.set(api.id, entry);
  }
  if (bound.size !== queryRoutes.size) throw invalid();
  // Several registrations can share a path. Resolve each saved association
  // by ID, preferring the dedicated reader when both apps cover that ID.
  const grantedIds = new Set();
  // The wire call sends a URI, not the catalog registration ID. A shared
  // route cannot safely represent two different business action kinds.
  const routeKinds = new Map([...queryRoutes.keys()].map(uri => [uri, 'query']));
  for (const grant of grants) {
    const entry = byId.get(grant?.id);
    if (!entry || grantedIds.has(entry.id) ||
        ['uri', 'code', 'name', 'method', 'kind'].some(key => entry[key] !== grant[key]) ||
        (metadata.test(entry.uri) && entry.kind !== 'query')) throw invalid();
    const previousKind = routeKinds.get(entry.uri);
    if (previousKind && previousKind !== entry.kind) throw invalid();
    routeKinds.set(entry.uri, entry.kind);
    grantedIds.add(entry.id);
    if (entry.application) continue;
    entry.application = application;
    entry.operation = entry.kind === 'query' ? 'ncc_api_query' : 'ncc_api_execute';
  }
  return { origin, dir, asOf, exchangeAccount, apis: [...byId.values()], byId };
}

function selectApi(catalog, { apiId, code }) {
  if (Boolean(apiId) === Boolean(code)) throw fail('INVALID_ARGUMENT', '请传 apiId 或 code 中的一个。');
  const matches = apiId ? [catalog.byId.get(apiId)].filter(Boolean) : catalog.apis.filter(api => api.code === code);
  if (!matches.length) throw fail('NCC_API_NOT_FOUND', '本站未登记该接口。');
  if (matches.length !== 1) throw fail('NCC_API_AMBIGUOUS', '该编码对应多个接口，请用 ncc_api_catalog 按 code 查看候选并指定 apiId。');
  return matches[0];
}

function brief(api) {
  return { apiId: api.id, code: api.code, name: api.name, kind: api.kind, group: api.group,
    ...(api.objectId ? { objectId: api.objectId } : {}),
    operation: api.operation, ...(!api.operation ? { reason: api.reason || 'not_granted' } : {}) };
}

function page(items, offset, limit, project) {
  const slice = items.slice(offset, offset + limit);
  const next = offset + slice.length;
  return { matched: items.length, offset, items: project ? slice.map(project) : slice,
    ...(next < items.length ? { nextOffset: next } : {}) };
}

// Return ready-to-call MCP arguments, not URLs. Live discovery is optional:
// opening a cached definition must not submit a request or consume a page.
function liveQueries(catalog, method, keys = []) {
  const api = catalog.apis.find(item => item.operation === 'ncc_api_query' &&
    item.uri === '/nccloud/api/opm/category/' + method);
  if (!api) return {};
  const targets = method === 'getAPICategories' ? [null] : [...new Set(keys.filter(Boolean))];
  if (!targets.length) return {};
  const view = {
    getAPICategories: { select: ['code', 'name', 'pk_api'] },
    getApisById: { select: ['code', 'name', 'pk_api', 'apiuri'] },
    // The spelling is part of the platform response contract.
    getDetailAPIInfo: { rowsAt: 'requestParamters', select: ['name', 'param_type', 'is_necessary', 'pid', 'pk_reqparam'] }
  }[method];
  return { metadataQueries: targets.map(pk => ({ operation: 'ncc_api_query',
    args: { apiId: api.id, data: pk ? { pk_api: pk } : {}, ...view, limit: 25 } })) };
}

function browse(catalog, { path = [], keyword, kind, code, availableOnly, offset = 0, limit = 20 }) {
  const inPath = catalog.apis.filter(api => path.every((key, i) => api.group[i].split(' ')[0] === key));
  if (path.length && !inPath.length) throw fail('NCC_API_PATH_NOT_FOUND', '层级不存在，请沿上一级返回的 path 查询。');
  const needle = keyword?.toLowerCase();
  const matches = inPath.filter(api => (!availableOnly || api.operation) && (!kind || api.kind === kind) &&
    (!code || api.code === code) && (!needle || [api.code, api.name, api.uri, ...api.group]
      .some(text => text.toLowerCase().includes(needle))));
  const level = keyword || code || kind ? 'operation' : levels[path.length];
  const summary = { asOf: catalog.asOf, level, path, registered: matches.length,
    available: matches.filter(api => api.operation).length };
  if (level === 'operation') {
    return { ...summary, ...page(matches, offset, limit, brief),
      ...(path.length === 3 ? liveQueries(catalog, 'getApisById', inPath.map(api => api.objectId)) : {}),
      next: '传 apiId 给 ncc_api_describe，查看参数、授权和同一对象的查询。只查必填字段或主键加 requiredOnly:true。' };
  }
  const groups = new Map();
  for (const api of matches) {
    const label = api.group[path.length];
    const key = label.split(' ')[0];
    if (!groups.has(key)) groups.set(key, { name: label.slice(key.length + 1), path: [...path, key],
      registered: 0, available: 0, kinds: {} });
    const group = groups.get(key);
    // A portal upgrade can leave multiple registrations under one label.
    if (level === 'object' && api.objectId) {
      group.objectIds ??= [];
      if (!group.objectIds.includes(api.objectId)) group.objectIds.push(api.objectId);
    }
    group.registered++;
    if (api.operation) group.available++;
    group.kinds[api.kind] = (group.kinds[api.kind] || 0) + 1;
  }
  return { ...summary, ...page([...groups.values()], offset, limit), ...liveQueries(catalog, 'getAPICategories'),
    next: '将目标分组的 path 原样传给 ncc_api_catalog；按 keyword、code 或 kind 可直达动作。' };
}

function details(catalog, api, { section, requiredOnly, offset = 0, limit = 25 }) {
  const result = { ...brief(api), uri: api.uri, method: api.method, application: api.application,
    asOf: catalog.asOf, parameterSource: api.fieldSource || 'unavailable',
    ...liveQueries(catalog, 'getDetailAPIInfo', [api.id]) };
  if (api.operation === 'ncc_api_execute') {
    result.readback = catalog.apis.filter(other => other.operation === 'ncc_api_query' &&
      other.group.every((label, i) => api.group[i] === label)).map(({ id, code, name }) => ({ apiId: id, code, name }));
    result.next = (api.kind === 'delete' ? '删除前先让用户确认具体单据，收回并删除不可当作单纯收回。' :
      api.kind === 'submit' ? '提交可能启动流程，先核对具体单据和本次提交授权。' : '确认本次操作已获授权。') +
      '传 apiId、唯一 requestId 和 data。执行后另查原记录，结果不明不得重放。';
    if (api.uri === '/nccloud/api/uapbd/measdoc/measdoc/update') {
      result.exchange = { idPath: 'ufinterface.bill.id', source: 'identifiers[0].bdocid',
        note: '修改由本应用新增的计量单位时，沿用新增回执的交换单号和发送方，replace 填 Y。只给编码可能报重复，不能用档案主键代替交换单号。' };
    }
  } else if (api.operation) {
    result.next = '用 ncc_api_query 传 apiId 和 data；limit:0 可查看实际响应结构。';
  }
  if (!api.fieldSource) return result;

  // Only the selected route's documentation is read. No example values or
  // parameters from a similarly named endpoint are substituted.
  const doc = readJson(path.join(catalog.dir, 'parameters', api.id + '.json'));
  if (doc?.id !== api.id || doc.uri !== api.uri || !Array.isArray(doc.fields)) throw invalid();
  const groups = new Map();
  const fields = doc.fields.filter(field => {
    const name = field.group || 'root';
    if (!groups.has(name)) groups.set(name, { section: name, fields: 0, required: 0 });
    const group = groups.get(name);
    group.fields++;
    if (field.required === true) group.required++;
    return (!section || name === section) && (!requiredOnly || field.required === true);
  });
  if (section && !groups.has(section)) throw fail('INVALID_ARGUMENT', 'section 必须取自本接口的 sections。');
  const { items, ...paging } = page(fields, offset, limit);
  if (doc.noParameters === true) result.noParameters = true;
  if (catalog.exchangeAccount && doc.fields.some(f => f.group === 'ufinterface' && f.name === 'account')) {
    result.useBoundAccount = true;
  }
  return { ...result, bodyType: doc.root, containers: doc.containers, billtype: doc.billtype,
    sections: [...groups.values()], ...paging, parameters: items, response: doc.response };
}

module.exports = { kinds, operationsFor, selectApi, browse, details, validRoute };
