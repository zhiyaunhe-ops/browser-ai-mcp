'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { kinds, operationsFor, selectApi, browse, details, validRoute } = require('./ncc-api-catalog');

const fail = (code, message) => Object.assign(new Error(message), { code });
const provider = path.resolve(__dirname, '../scripts/ncc-openapi.py');

// The local catalog is installed from the application's saved associations.
// Never accept a host, route, method, credentials or request headers from MCP.
function catalogFor(directory, origin) {
  const file = path.join(directory, 'ncc-openapi', encodeURIComponent(origin) + '.json');
  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw fail('NCC_API_UNBOUND', '当前站点未安装独立的业务查询目录。');
    throw fail('NCC_API_INVALID_CATALOG', '无法读取当前站点的查询目录。');
  }
  const { apis, application } = catalog || {};
  if (catalog?.origin !== origin || catalog.active !== true || !/^[\w-]+$/.test(application || '') ||
      !Array.isArray(apis) || !apis.length || catalog.total !== apis.length ||
      !apis.every(validRoute) ||
      new Set(apis.map(api => api.code)).size !== apis.length ||
      new Set(apis.map(api => api.uri)).size !== apis.length) {
    throw fail('NCC_API_INVALID_CATALOG', '站点、应用或查询清单与已核准的授权不一致。');
  }
  return catalog;
}

function describe({ code, name, uri, method, group }) {
  const fx = uri.match(/^\/nccloud\/api\/arap\/(rec|payable)agiotage\/(sum|detail)query$/);
  const web = fx && { operation: 'ncc_fx_query', side: fx[1] === 'rec' ? 'ar' : 'ap',
    view: fx[2] === 'sum' ? 'summary' : 'detail' };
  return { code, name, module: uri.split('/')[3], uri, method, group, ...(web ? { web } : {}) };
}

function findApis(catalog, { keyword, module, code, offset = 0, limit = 15 }) {
  const needle = keyword?.toLowerCase();
  const matches = catalog.apis.filter(api =>
    (!module || api.uri.split('/')[3].toLowerCase() === module.toLowerCase()) &&
    (!code || code === api.code) &&
    (!needle || [api.code, api.name, api.uri, ...(api.group || [])].some(s => s.toLowerCase().includes(needle))));
  const items = matches.slice(offset, offset + limit).map(describe);
  const result = { application: catalog.application, granted: catalog.apis.length,
    matched: matches.length, offset, items };
  if (offset + items.length < matches.length) result.nextOffset = offset + items.length;
  if (items.length && matches.length === 1) {
    const api = matches[0];
    result.parameters = api.fields || [];
    result.parameterSource = api.fieldSource || 'unavailable';
  }
  return result;
}

function postApi(input, mode = 'query', track) {
  return new Promise(resolve => {
    const failed = code => resolve({ ok: false, code });
    const proc = execFile('python', ['-I', '-B', '-X', 'utf8', provider, mode],
      { windowsHide: true, timeout: 45000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) return failed(err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'NCC_API_TOO_LARGE' :
          err.code === 'ENOENT' ? 'NCC_API_DEPENDENCY_MISSING' : 'NCC_API_CLIENT_FAILED');
        try { resolve(JSON.parse(stdout)); }
        catch { failed('NCC_API_CLIENT_FAILED'); }
      });
    // Only settle after the provider exits, including broken pipes/timeouts.
    proc.stdin.on('error', () => {});
    if (track && proc.pid) {
      try { track(proc.pid); }
      catch { proc.stdin.end(); return; }
    }
    proc.stdin.end(JSON.stringify(input));
  });
}

function at(value, key) {
  return key.split('.').reduce((obj, part) =>
    obj != null && Object.hasOwn(obj, part) ? obj[part] : undefined, value);
}

function project(data, { rowsAt, select, groupBy, offset = 0, limit = 10 }) {
  const target = rowsAt ? at(data, rowsAt) : data;
  if (target === undefined) throw fail('NCC_API_ROWS_NOT_FOUND', '响应不含 rowsAt 路径。先不传 rowsAt，传 limit:0 查结构。');
  const source = Array.isArray(target) ? target : target == null ? [] : [target];
  let list = source;
  if (groupBy) {
    const counts = new Map();
    for (const row of source) {
      const value = at(row, groupBy);
      if (value === undefined || (value !== null && typeof value === 'object')) {
        throw fail('NCC_API_FIELD_NOT_FOUND', 'groupBy 必须是每条记录都存在的单值字段。');
      }
      counts.set(value, (counts.get(value) || 0) + 1);
    }
    list = Array.from(counts, ([value, count]) => ({ value, count }));
  }
  const sample = list[offset] ?? list[0];
  const columns = sample && typeof sample === 'object' ? Object.keys(sample) : [];
  const result = { count: source.length, ...(groupBy ? { groupBy, groups: list.length } : {}), offset, rows: [] };
  if (!limit) {
    result.columns = columns.slice(0, 200);
    result.nested = Object.fromEntries(result.columns.flatMap(key => {
      const value = sample[key];
      if (!value || typeof value !== 'object') return [];
      const row = Array.isArray(value) ? value[0] : value;
      return [[key, { ...(Array.isArray(value) ? { count: value.length } : {}),
        columns: row && typeof row === 'object' ? Object.keys(row).slice(0, 80) : [] }]];
    }));
  }
  const missing = new Map();
  let remaining = 12000;
  for (const row of list.slice(offset, offset + limit)) {
    const item = select ? Object.fromEntries(select.map(key => [key, at(row, key)])) : row;
    const absent = select ? Object.keys(item).filter(key => item[key] === undefined) : [];
    for (const key of absent) {
      // Validate against the upstream response, not just the requested slice.
      if (!missing.has(key) && !list.some(record => at(record, key) !== undefined)) {
        throw fail('NCC_API_FIELD_NOT_FOUND', `本次响应中没有字段 ${key}。用 limit:0 查看首行字段和子表结构。`);
      }
      item[key] = null;
    }
    remaining -= JSON.stringify(item).length + 1;
    if (remaining < 0) {
      if (!result.rows.length) throw fail('NCC_API_ROW_TOO_LARGE', '单行过长，请用 select 选取字段或 rowsAt 定位子表。');
      break;
    }
    result.rows.push(item);
    for (const key of absent) missing.set(key, (missing.get(key) || 0) + 1);
  }
  if (missing.size) result.missingCounts = Object.fromEntries(missing);
  if (limit && offset + result.rows.length < list.length) result.nextOffset = offset + result.rows.length;
  return result;
}

async function queryApi(catalog, api, args, send = postApi) {
  const reply = await send({ origin: catalog.origin, app: catalog.application, uri: api.uri, data: args.data });
  if (!reply.ok) {
    if (reply.code === 'NCC_API_INVALID_RESPONSE') {
      const message = api.uri.endsWith('/opm/category/getDetailAPIInfo')
        ? '平台未返回可解析的接口定义。用 ncc_api_describe 核对本站卡片和文档；缺少定义不代表无需参数。'
        : '查询接口没有返回可验证的响应对象，无法判断行数。请核对接口定义及查询条件。';
      throw fail(reply.code, message);
    }
    const detail = [reply.stage, reply.platformCode, reply.reason, reply.kind].filter(Boolean).join(' / ');
    const fallback = reply.platformCode === 'HTTP_500' && describe(api).web
      ? '请在授权工作台使用 ncc_fx_query 和 ncc_fx_read 核对。' : '';
    throw fail(reply.code, '高级版 OpenAPI 查询失败' + (detail ? '：' + detail : '') + '。' + fallback);
  }
  const slice = project(reply.data, args);
  const { pagination } = reply;
  // Some master-data APIs return a zero-filled pageInfo even with live rows.
  // Keep that separate from an actual empty page.
  const page = pagination?.total === 0 && slice.count
    ? { paginationIgnored: true }
    : Object.keys(pagination || {}).length ? { pagination } : {};
  return { ok: true, source: 'NC Cloud OpenAPI', application: catalog.application,
    ...(args.apiId ? { apiId: api.id } : {}), code: api.code, name: api.name, ...page, ...slice };
}

function withAccount(data, catalog) {
  if (!data.ufinterface || typeof data.ufinterface !== 'object' ||
      Array.isArray(data.ufinterface) || Object.hasOwn(data.ufinterface, 'account')) {
    throw fail('INVALID_ARGUMENT', 'useBoundAccount 仅适用于未提供 account 的 ufinterface 对象。');
  }
  if (typeof catalog.exchangeAccount !== 'string' || !catalog.exchangeAccount.trim()) {
    throw fail('NCC_API_ACCOUNT_UNBOUND', '本站尚未核对交换平台账套编码，不能用数据源名称代替。');
  }
  return { ...data, ufinterface: { ...data.ufinterface, account: catalog.exchangeAccount } };
}

function checkNumbers(value) {
  if (typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
    throw fail('INVALID_ARGUMENT', '写入数值超出安全范围。长整数和高精度金额请按接口约定传字符串。');
  }
  if (value && typeof value === 'object') Object.values(value).forEach(checkNumbers);
}

async function executeApi(catalog, api, data, track, send = postApi) {
  const reply = await send({ origin: catalog.origin, app: api.application, uri: api.uri, data }, 'execute', track);
  if (!reply.ok) {
    const detail = reply.reason === 'exchange_account' ? '请核对交换平台账套编码，不能直接用数据源名称' : reply.reason;
    const reason = [reply.stage, reply.platformCode, detail].filter(Boolean).join(' / ');
    const error = fail(reply.code, '高级版 OpenAPI 未接受操作' + (reason ? '：' + reason : '') + '。');
    error.rejected = ['NCC_API_REJECTED', 'NCC_API_UNBOUND', 'NCC_API_BINDING_MISMATCH',
      'NCC_API_INVALID_REQUEST', 'NCC_API_DEPENDENCY_MISSING'].includes(reply.code) || reply.stage === 'token';
    throw error;
  }
  // A success response is not a readback. Keep generated identifiers, never
  // mirror an entire bill or the submitted data into the execution receipt.
  const records = Array.isArray(reply.data) ? reply.data : [reply.data];
  const identifiers = [];
  for (const record of records.slice(0, 20)) {
    const fields = record && typeof record === 'object' ? Object.entries(record) : [['id', record]];
    const values = fields.filter(([key, value]) =>
      /^(?:id|pk|pk_[\w]+|bdocid|billid|billno|code|primarykey)$/i.test(key) &&
      ['number', 'string'].includes(typeof value) && /^[\w.-]{1,100}$/.test(value)).slice(0, 12);
    if (values.length) identifiers.push(Object.fromEntries(values));
  }
  return { ok: true, source: 'NC Cloud OpenAPI', application: api.application,
    apiId: api.id, code: api.code, name: api.name, kind: api.kind, identifiers, readbackRequired: true };
}

function registerOpenApi(operations, service, send) {
  const { z } = require('zod');
  const text = z.string().trim().min(1);
  const key = text.regex(/^[\w\u4e00-\u9fff-]+(?:\.[\w\u4e00-\u9fff-]+)*$/);
  const common = { runId: text, offset: z.number().int().nonnegative().optional() };
  const load = runId => catalogFor(service.store.directory, new URL(service.run(runId).url).origin);
  const index = runId => operationsFor(service.store.directory, load(runId));
  const data = z.union([z.record(z.unknown()), z.array(z.unknown())]);
  const useAccount = z.boolean().optional().describe('单据交换要求 ufinterface.account 时传 true，由宿主使用已绑定账套，不再传 account。');
  const listSize = z.number().int().min(1).max(50).optional();
  const view = { ...common, requestId: text.optional(), select: z.array(key).min(1).max(50).optional(),
    limit: z.number().int().min(0).max(100).optional() };

  async function read(businessTool, { runId, requestId, ...args }, uri) {
    let catalog = load(runId);
    let api;
    const registry = args.apiId || args.useBoundAccount ? operationsFor(service.store.directory, catalog) : null;
    if (args.apiId) {
      api = selectApi(registry, args);
      if (api.operation !== 'ncc_api_query') throw fail('NCC_API_NOT_GRANTED', '该接口不在本站查询授权中。');
      catalog = { origin: catalog.origin, application: api.application };
    } else {
      api = catalog.apis.find(item => uri ? item.uri === uri : item.code === args.code);
    }
    if (!api) throw fail('NCC_API_NOT_GRANTED', '不在本站业务查询授权中，请用 ncc_api_find 核对。');
    if (args.select && args.groupBy) throw fail('INVALID_ARGUMENT', 'select 和 groupBy 只能选一个。');
    const input = args.useBoundAccount ? { ...args, data: withAccount(args.data, registry) } : args;
    const execution = await service.browserRun({
      runId, requestId: requestId || randomUUID(), purpose: 'observe', memo: false,
      businessTool, domain_tag: service.run(runId).domain_tag,
      args: { ...args, application: catalog.application, uri: api.uri }, timeoutMs: 45000
    }, { read: () => queryApi(catalog, api, input, send), waitMs: 45000 });
    const { executionId, state, observationId, result, error } = execution;
    return { executionId, state, observationId, edition: service.run(runId).domain_tag, result, error,
      ...(result?.ok && args.limit === 0 ? {
        next: '本次查询已完成。行数看 result.count，产品版本看 edition，接口编码看 result.code，引用上面的 executionId。'
      } : {}) };
  }

  operations.set('ncc_api_catalog', {
    description: '分级查本站全部 OpenAPI：不传条件列领域；沿返回的 path 进入模块、业务对象和动作。keyword、code 或 kind 可在任一层直达动作。operation 为空表示只有目录，availableOnly 只看已关联。按需用 metadataQueries 实查平台定义。',
    schema: z.object({ ...common, path: z.array(text).max(3).optional(), keyword: text.optional(),
      code: text.optional(), kind: z.enum(kinds).optional(), availableOnly: z.boolean().optional(), limit: listSize }).strict(),
    method: ({ runId, ...args }) => browse(index(runId), args)
  });
  operations.set('ncc_api_describe', {
    description: '按 apiId 或唯一 code 展开单个接口的路径、执行入口、参数和回读候选。section 指定表头或子表，requiredOnly 只看文档标为必填的字段。metadataQueries 给出实查参数的只读调用。',
    schema: z.object({ ...common, apiId: text.optional(), code: text.optional(),
      section: text.optional(), requiredOnly: z.boolean().optional(), limit: listSize }).strict(),
    method({ runId, ...args }) {
      const catalog = index(runId);
      const api = selectApi(catalog, args);
      const { web } = describe(api);
      return { ...details(catalog, api, args), ...(web ? { web } : {}) };
    }
  });
  operations.set('ncc_api_execute', {
    description: '执行一次已授权的新增、修改、保存、提交、收回或删除等业务操作。删除须先确认目标。传目录中的精确 apiId、本站唯一 requestId、非空 data。执行回执不能代替验收。另用查询核对目标；状态未知时先 run_get，再读原记录，切勿重放。',
    schema: z.object({ runId: text, apiId: text, requestId: text, data,
      useBoundAccount: useAccount,
      resolutions: z.array(z.object({ executionId: text, observationId: text, note: text }).strict()).optional() }).strict(),
    async method({ runId, requestId, apiId, data, resolutions, useBoundAccount = false }) {
      const catalog = index(runId);
      const api = selectApi(catalog, { apiId });
      if (api.operation !== 'ncc_api_execute') throw fail('NCC_API_NOT_GRANTED', '未关联该业务写入。请用 ncc_api_describe 核对。');
      if (!Object.keys(data).length) throw fail('INVALID_ARGUMENT', '业务写入需要非空请求体。');
      if (useBoundAccount) data = withAccount(data, catalog);
      checkNumbers(data);
      const execution = await service.browserRun({
        runId, requestId, resolutions, purpose: 'execute', memo: false, businessTool: 'ncc_api_execute',
        domain_tag: service.run(runId).domain_tag, timeoutMs: 45000,
        args: { apiId, code: api.code, uri: api.uri, application: api.application, kind: api.kind, useBoundAccount }
      }, { body: data, write: track => executeApi(catalog, api, data, track, send), waitMs: 45000 });
      const { executionId, state, executionStopped, result, error } = execution;
      return { executionId, state, executionStopped, result, error };
    }
  });
  operations.set('ncc_api_find', {
    description: '按业务名、API 编码或模块查本站已授权的只读数据接口。唯一匹配时返回已知请求参数。目录不代表实际查询结果。',
    schema: z.object({ ...common, keyword: text.optional(), module: text.optional(), code: text.optional(),
      limit: listSize }).strict(),
    method: ({ runId, ...args }) => findApis(load(runId), args)
  });
  operations.set('ncc_api_query', {
    description: '直接查业务数据。传 ncc_api_catalog 的 apiId 或 ncc_api_find 的只读 code，以及请求体 data。limit:0 只看本次响应的行数和结构；rowsAt 指定嵌套列表，select 支持点路径，部分缺失补 null 并按返回行统计 missingCounts，offset/limit 只裁剪本次响应，服务端分页放 data。新读用新 requestId。',
    schema: z.object({ ...view, code: text.optional(), apiId: text.optional(), data, useBoundAccount: useAccount,
      rowsAt: key.optional(), groupBy: key.optional().describe('按单值字段汇总本次响应，只返回 value、count。') }).strict(),
    method(args) {
      if (Boolean(args.apiId) === Boolean(args.code)) throw fail('INVALID_ARGUMENT', '请传 apiId 或只读 code 中的一个。');
      return read('ncc_api_query', args);
    }
  });

  const bills = { ap: 'payablebill', pay: 'paybill', ar: 'recbill', rec: 'gatheringbill' };
  operations.set('ncc_api_bills', {
    description: '直接按财务组织编码和单据日期闭区间查应付单 ap、付款单 pay、应收单 ar、收款单 rec。organization 传已给的组织编码，不用先查组织主键。日期 YYYY-MM-DD。默认返回单号、日期和组织编码；limit:0 看行数及字段，select 可指定金额等字段。',
    schema: z.object({ ...view, kind: z.enum(['ap', 'pay', 'ar', 'rec']),
      organization: text, from: z.string().date(), through: z.string().date() }).strict(),
    method({ kind, organization, from, through, select = ['billno', 'billdate', 'pk_org_code'], ...args }) {
      if (from > through) throw fail('INVALID_ARGUMENT', '开始日期不能晚于结束日期。');
      const data = { pk_org: organization, billdate: from + ',' + through };
      return read('ncc_api_bills', { ...args, data, select }, '/nccloud/api/arap/' + bills[kind] + '/query');
    }
  });

  const partnerPaths = {
    supplier: '/nccloud/api/uapbd/supplierquery/supplierbaseinfo/supplierbaseinfoquery',
    customer: '/nccloud/api/uapbd/customermanage/querycustomerinfo/queryCustomerBaseInfo'
  };
  operations.set('ncc_api_partners', {
    description: '查客户、供应商基本信息。默认只查启用档案，organization 传集团或业务单元编码，省略查所有组织。供应商按 pageIndex 从 0 翻页，看 pagination.total；客户按实际 count，勿把无效分页当零。offset/limit 只裁剪返回行。',
    schema: z.object({ ...view, kind: z.enum(['supplier', 'customer']), organization: text.optional(),
      includeDisabled: z.boolean().optional(), pageIndex: z.number().int().nonnegative().optional() }).strict(),
    method({ kind, organization, includeDisabled, pageIndex = 0, select = ['code', 'name', 'enablestate'], ...args }) {
      if (pageIndex && kind === 'customer') throw fail('INVALID_ARGUMENT', '客户接口不按页返回，请用 offset。');
      const filters = { ...(organization ? { pk_org: [organization] } : {}), ...(!includeDisabled ? { enablestate: '2' } : {}) };
      const data = { ufinterface: { sender: 'default', data: filters, pageInfo: { pageIndex: String(pageIndex), pageSize: '500' } } };
      return read('ncc_api_partners', { ...args, data, select }, partnerPaths[kind]);
    }
  });
}

module.exports = { registerOpenApi, catalogFor, findApis, queryApi };
