'use strict';

const { z } = require('zod');
const { at, project } = require('./query-projection');
const { contract } = require('./flagship-contract');

const key = z.string().trim().min(1);
const field = z.string().regex(/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/);
const readFields = {
  select: z.array(field).min(1).max(50).describe('返回字段原名，例如 ["code","name"]。'),
  where: z.record(field, z.union([key, z.number().finite(), z.boolean()])).optional()
    .describe('精确条件，例如 {"code":"AB01"}；只接受定义声明的字段。'),
  limit: z.number().int().min(1).max(100).optional(),
  formulaUri: z.string().regex(/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/).optional()
    .describe('已确认的对象全名。仅当精确查到唯一记录和 id 时，按该 id 补查未返回的同名字段。')
};

function invalid(message) {
  throw Object.assign(Error(message), { code: 'INVALID_ARGUMENT' });
}

// A request field belongs to one location. Never forward an undeclared
// condition as a top-level argument or silently turn it into a full scan.
function planRead(def, { where = {}, select, limit = 10, formulaUri }) {
  if (contract(def).operation !== 'flagship_api_query') invalid('只能读取已发布的查询接口。');
  const { request = [], query = [] } = def;
  const wrapper = request.length === 1 && request[0].children?.length && !request[0].array ? request[0] : null;
  const fields = wrapper ? wrapper.children : request;
  const input = {}, queryParams = {};
  const keys = Object.keys(where);
  if (formulaUri && (!keys.length || select.length > 12)) invalid('公式补查需要精确条件和不超过 12 个字段。');
  if (!keys.length && /\/(?:detail|getbyid|querybyid)$/i.test(def.path)) invalid('明细查询需要提供定位条件。');
  const columns = [...new Set([...keys, ...select, ...(formulaUri ? ['id'] : [])])];
  const paging = { pageIndex: 1, pageSize: Math.max(limit, formulaUri ? 2 : 1) };
  for (const name of keys) {
    const matches = [...fields, ...query].filter(p => p.name === name);
    if (matches.length !== 1 || matches[0].children?.length || Object.hasOwn(paging, name) || name === 'fields') {
      invalid('条件未声明、层级不明确或属于控制参数：' + name + '。核对 request 和 query，复杂参数用 flagship_api_query。');
    }
  }
  const missing = [];
  for (const [params, out] of [[fields, input], [query, queryParams]]) {
    for (const { name, array, required, type } of params) {
      if (Object.hasOwn(where, name)) out[name] = array ? [where[name]] : where[name];
      else if (Object.hasOwn(paging, name)) out[name] = paging[name];
      else if (name === 'fields' && type === 'string') out[name] = array ? columns : columns.join(',');
      else if (required) missing.push(name);
    }
  }
  if (missing.length) invalid('还需提供必填参数：' + missing.join('、') + '。不能臆造业务条件。');
  const data = wrapper ? { [wrapper.name]: input } : input;
  return { data, ...(Object.keys(queryParams).length && { queryParams }), select, limit };
}

// Only a one-to-one, untrimmed gateway response can supply an id to the
// formula layer. Returning false, zero, an empty string or null is evidence.
async function readPage(records, pagination, { where = {}, select, limit = 10, formulaUri }, supplement) {
  if (records.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw Object.assign(Error('返回的不是记录列表，请核对接口定义和数据层级。'), { code: 'INVALID_QUERY_ROWS' });
  }
  const keys = Object.keys(where);
  const rows = records.filter(row => keys.every(k => {
    const value = at(row, k);
    return value === where[k] || (Number.isSafeInteger(value) && String(value) === where[k]);
  }));
  const missing = [], present = [];
  for (const name of new Set(select)) {
    (rows.some(row => at(row, name) !== undefined) ? present : missing).push(name);
  }
  const page = project(rows, { select: present, limit });
  if (rows.length !== records.length) {
    page.unmatched = records.length - rows.length;
    if (!rows.length) {
      page.ok = false;
      page.next = '返回行没有精确匹配或未返回定位键。不要把过滤前的首行当成目标。';
    }
  }
  if (!rows.length || !missing.length) return page;
  page.apiMissing = missing;
  const id = at(rows[0], 'id');
  if (!formulaUri || !keys.length || records.length !== 1 ||
      (pagination.recordCount != null && Number(pagination.recordCount) !== 1) ||
      (pagination.pageCount != null && Number(pagination.pageCount) !== 1) ||
      (pagination.recordCount == null && Number(pagination.pageSize) === 1) ||
      !(typeof id === 'string' && id.trim() || Number.isSafeInteger(id))) {
    page.ok = false;
    page.next = '保留已返回字段。缺项不等于空值；确认对象和唯一记录 id 后才可用旗舰版公式补查。';
    return page;
  }
  page.formula = await supplement({ uri: formulaUri, key: 'id', value: String(id), fields: missing });
  if (page.formula?.error || missing.some(name =>
    !page.formula?.results?.some(x => x.field === name && x.result?.isSuccess === true &&
      Object.hasOwn(x.result, 'excuteResult')))) page.ok = false;
  return page;
}

function readNext(reply) {
  if (reply.state === 'running' || reply.state === 'queued') return '按原 executionId 用 run_get 查状态，不重发。';
  if (reply.state && reply.state !== 'succeeded') {
    return '本次读取未完成，检查错误和缺项；身份或权限失败即停，不切换身份或重发相同请求。';
  }
  if (reply.result?.ok === false) {
    return '保留已核实的字段，核对 apiMissing、formula 或 unmatched。不能把缺项当空值，勿原样重试。';
  }
  return '按已返回的路径、定义或字段答复，缺项单列。只读查询不用 run_finish，不补建验收步骤。';
}

// run_begin is discovery-only unless the client explicitly requests a
// lookup. Even then, a path question cannot expand into a data read.
async function inlineLookup({ runId, editionRoute: route, view, options, read }) {
  const candidates = route.candidates || [];
  const gap = message => ({ candidates, next: message, ...(route.unresolvedObjects && {
    unresolvedObjects: route.unresolvedObjects }) });
  if (route.intentKind !== 'read' || !candidates.length) {
    return gap('没有匹配的只读路径。核对对象、动作和已授权目录，未查询数据。');
  }
  if (view === 'catalog') return { candidates, next: '直接按候选的应用、路径和标题回答。仅目录，不再查数或交接。' };
  if (route.stage === 'catalog') return gap('原问题只问目录，未查询定义或数据。');
  let operation, args;
  if (view === 'definition') {
    const ids = [...new Set(candidates.map(api => api.apiId))];
    if (ids.length > 6 || route.candidateCount) return gap('候选过多，先按业务模块或具体接口名缩小范围。');
    operation = 'flagship_api_describe';
    args = { ...(ids.length === 1 ? { apiId: ids[0] } : { apiIds: ids }), requestOnly: true };
  } else {
    if (route.stage !== 'rows') return gap('原问题只问定义，未查询业务数据。');
    if (route.requiresFilter && !Object.keys(options.where || {}).length) {
      return gap('按键查数必须提供 where 精确条件。未发出无条件查询。');
    }
    if (!route.api || route.unresolvedObjects || route.filter) {
      return gap('未唯一确定查询或需要专门的筛选。先核对候选，不自动选应用。');
    }
    operation = 'flagship_api_read';
    args = { apiId: route.api.apiId, application: route.api.application, ...options };
  }
  const reply = await read({ runId, operation, args });
  return { ...(view === 'definition' ? { candidates } : { api: route.api }),
    ...(route.unresolvedObjects && { unresolvedObjects: route.unresolvedObjects }),
    ...(reply.executionId && { executionId: reply.executionId }), ...(reply.state && { state: reply.state }),
    lookupResult: reply.result ?? reply, next: readNext(reply) };
}

module.exports = { readFields, planRead, readPage, inlineLookup, readNext };
