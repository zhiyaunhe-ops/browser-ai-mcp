'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');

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
      apis.some(api => !api || !/^[\w-]+$/.test(api.code || '') || !api.name || api.method !== 'POST' ||
        !/^\/nccloud\/api\/[\w-]+(?:\/[\w-]+)+$/.test(api.uri)) ||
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

function postQuery(input) {
  return new Promise(resolve => {
    const failed = code => resolve({ ok: false, code });
    const proc = execFile('python', ['-I', '-B', '-X', 'utf8', provider, 'query'],
      { windowsHide: true, timeout: 45000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) return failed(err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'NCC_API_TOO_LARGE' :
          err.code === 'ENOENT' ? 'NCC_API_DEPENDENCY_MISSING' : 'NCC_API_CLIENT_FAILED');
        try { resolve(JSON.parse(stdout)); }
        catch { failed('NCC_API_CLIENT_FAILED'); }
      });
    proc.stdin.on('error', () => failed('NCC_API_CLIENT_FAILED'));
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
  let remaining = 12000;
  for (const row of list.slice(offset, offset + limit)) {
    const item = select ? Object.fromEntries(select.map(key => [key, at(row, key)])) : row;
    if (select && select.some(key => item[key] === undefined)) {
      throw fail('NCC_API_FIELD_NOT_FOUND', '所选字段不存在。用 limit:0 查看首行字段和子表结构。');
    }
    remaining -= JSON.stringify(item).length + 1;
    if (remaining < 0) {
      if (!result.rows.length) throw fail('NCC_API_ROW_TOO_LARGE', '单行过长，请用 select 选取字段或 rowsAt 定位子表。');
      break;
    }
    result.rows.push(item);
  }
  if (limit && offset + result.rows.length < list.length) result.nextOffset = offset + result.rows.length;
  return result;
}

async function queryApi(catalog, api, args, send = postQuery) {
  const reply = await send({ origin: catalog.origin, app: catalog.application, uri: api.uri, data: args.data });
  if (!reply.ok) {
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
    code: api.code, name: api.name, ...page, ...slice };
}

function registerOpenApi(operations, service, send) {
  const { z } = require('zod');
  const text = z.string().trim().min(1);
  const key = text.regex(/^[\w\u4e00-\u9fff-]+(?:\.[\w\u4e00-\u9fff-]+)*$/);
  const common = { runId: text, offset: z.number().int().nonnegative().optional() };
  const load = runId => catalogFor(service.store.directory, new URL(service.run(runId).url).origin);
  const view = { ...common, requestId: text.optional(), select: z.array(key).min(1).max(50).optional(),
    limit: z.number().int().min(0).max(100).optional() };

  async function read(businessTool, { runId, requestId, ...args }, uri) {
    const catalog = load(runId);
    const api = catalog.apis.find(item => uri ? item.uri === uri : item.code === args.code);
    if (!api) throw fail('NCC_API_NOT_GRANTED', '不在本站业务查询授权中，请用 ncc_api_find 核对。');
    if (args.select && args.groupBy) throw fail('INVALID_ARGUMENT', 'select 和 groupBy 只能选一个。');
    const execution = await service.browserRun({
      runId, requestId: requestId || randomUUID(), purpose: 'observe', memo: false,
      businessTool, domain_tag: service.run(runId).domain_tag,
      args: { ...args, application: catalog.application, uri: api.uri }, timeoutMs: 45000
    }, { read: () => queryApi(catalog, api, args, send), waitMs: 45000 });
    const { executionId, state, observationId, result, error } = execution;
    return { executionId, state, observationId, result, error };
  }

  operations.set('ncc_api_find', {
    description: '按业务名、API 编码或模块查本站已授权的只读数据接口。唯一匹配时返回已知请求参数。目录不代表实际查询结果。',
    schema: z.object({ ...common, keyword: text.optional(), module: text.optional(), code: text.optional(),
      limit: z.number().int().min(1).max(50).optional() }).strict(),
    method: ({ runId, ...args }) => findApis(load(runId), args)
  });
  operations.set('ncc_api_query', {
    description: '直接查业务数据。传 ncc_api_find 的精确 code 及请求体 data。limit:0 只看本次响应的行数和结构；rowsAt 指定嵌套列表，select 选字段（点路径），offset/limit 只裁剪本次响应，服务端分页放 data。新读用新 requestId。',
    schema: z.object({ ...view, code: text,
      data: z.union([z.record(z.unknown()), z.array(z.unknown())]),
      rowsAt: key.optional(), groupBy: key.optional().describe('按单值字段汇总本次响应，只返回 value、count。') }).strict(),
    method: args => read('ncc_api_query', args)
  });

  const bills = { ap: 'payablebill', pay: 'paybill', ar: 'recbill', rec: 'gatheringbill' };
  operations.set('ncc_api_bills', {
    description: '按财务组织编码和单据日期闭区间查应付单 ap、付款单 pay、应收单 ar、收款单 rec。日期 YYYY-MM-DD。默认返回单号、日期和组织编码；limit:0 看行数及字段，select 可指定金额等字段。',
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
