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
function planRead(def, { where = {}, select, limit = 10, formulaUri, hint }) {
  if (contract(def).operation !== 'flagship_api_query') invalid('只能读取已发布的查询接口。');
  const { request = [], query = [] } = def;
  const wrapper = request.length === 1 && request[0].children?.length && !request[0].array ? request[0] : null;
  const fields = wrapper ? wrapper.children : request;
  const input = {}, queryParams = {};
  const keys = Object.keys(where);
  if (formulaUri && (!keys.length || select.length > 12)) invalid('公式补查需要精确条件和不超过 12 个字段。');
  if (!keys.length && /\/(?:detail|getbyid|querybyid)$/i.test(def.path)) invalid('明细查询需要提供定位条件。');
  const columns = [...new Set([...keys, ...select, ...(formulaUri || hint ? ['id'] : [])])];
  const paging = { pageIndex: 1, pageSize: Math.max(limit, formulaUri || hint ? 2 : 1) };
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

const positive = ['enabled', 'enable', 'isEnabled', 'isEnable'];
const negative = ['stopStatus', 'stopstatus', 'isStopped', 'disabled', 'isDisabled'];
const flags = [...positive, ...negative];

// Keep related flags as evidence in their own names. A returned stopStatus
// is never an API column named enabled, nor is an unknown numeric enum a boolean.
function relatedFlags(row, missing) {
  if (!missing.some(name => flags.includes(name))) return;
  const values = flags.filter(name => typeof at(row, name) === 'boolean').map(name => ({
    field: name, value: at(row, name), meaning: negative.includes(name) ? '停用标志' : '启用标志'
  }));
  return values.length ? values : undefined;
}

// A full name supplied with a formula request can be proposed in a next
// call. It is not permission to execute that formula automatically.
function formulaHint(goal) {
  if (!/补查|核实|核对|公式|业务对象|对象全名|内部\s*id/i.test(goal)) return;
  const refs = [...goal.matchAll(/\b([a-z]\w*(?:\.[a-z]\w*)+\.[A-Z]\w*)\b(?:\.([a-z]\w*))?(?!\.\w)/g)];
  const uris = [...new Set(refs.map(match => match[1]))];
  if (uris.length === 1) return { uri: uris[0], fields: refs.map(match => match[2]).filter(Boolean) };
}

function exactCode(goal) {
  const codes = [...goal.matchAll(/(?:编码|\bcode\b)\s*[:：=]?\s*([A-Za-z0-9][\w.-]*)/ig)];
  if (codes.length !== 1 || /^(and|or|code|name|is|of)$/i.test(codes[0][1])) return;
  return codes[0][1].replace(/\.$/, '');
}

// Only propose a call. The gateway still validates the filter against the
// live request, and the caller confirms the exact fields and object first.
function keyedStart(goal, { apiId, application }) {
  const code = exactCode(goal);
  const hint = formulaHint(goal);
  if (!code || !hint) return;
  const { uri, fields } = hint;
  const requested = new Set(['code', ...fields]);
  if (/全名|名称|\bname\b/i.test(goal)) requested.add('name');
  if (/简称|\bshortname\b/i.test(goal)) requested.add('shortname');
  const flag = flags.find(name => new RegExp('\\b' + name + '\\b').test(goal));
  if (flag || /启用|停用/.test(goal)) requested.add(flag || 'enabled');
  if (requested.size === 1 || requested.size > 12) return;
  const select = [...requested];
  return { apiId, application, where: { code }, select, formulaUri: uri };
}

// Request and response fields are not interchangeable. Suggest only a
// declared scalar code filter and fields in this definition. The user may
// review/adjust this call before the first data read.
function suggestedRead(runId, goal, def) {
  if (!def?.published || def.kind !== 'query' || !def.apiId || !def.request?.some(f => f.name === 'code')) return;
  const code = exactCode(goal);
  if (!code || !/名称|全名|简称|启用|停用|\bname\b/i.test(goal)) return;
  const data = def.response?.find(f => f.name === 'data')?.children;
  const fields = data?.find(f => f.name === 'recordList')?.children ?? data;
  if (!fields?.some(f => f.name === 'code')) return;
  const select = fields.filter(({ name }) => name === 'code' ||
    (name === 'name' && /名称|全名|\bname\b/i.test(goal)) ||
    (/^(shortname|shortName)$/.test(name) && /简称|\bshortname\b/i.test(goal)) ||
    (flags.includes(name) && /启用|停用|\benabled\b/i.test(goal))).map(f => f.name);
  if (select.length < 2) return;
  const uri = formulaHint(goal)?.uri;
  return { tool: 'product_tools', arguments: { runId, operation: 'flagship_api_read',
    args: { apiId: def.apiId, where: { code }, select, ...(uri && { formulaUri: uri }) } } };
}

// Convert only simple first-page key lookups. Dropping any other filter
// would change the requested record, so complex requests stay on the raw API.
function recoverProjection(runId, goal, args) {
  const { apiId, application, data, select, limit } = args;
  if (!select?.length || limit === 0 || limit > 100 || args.formulaFallback || args.files ||
      args.pathParams || args.queryParams || args.rowsAt || args.offset || args.groupBy || args.bankInfo ||
      Array.isArray(data) || (data.pageIndex !== undefined && data.pageIndex !== 1)) return;
  const where = {};
  for (const [name, value] of Object.entries(data)) {
    if (['pageIndex', 'pageSize'].includes(name)) continue;
    if (!['id', 'code', 'billNo', 'billCode'].includes(name) || !(typeof value === 'string' && value.trim())) return;
    where[name] = value;
  }
  if (!Object.keys(where).length) return;
  const uri = formulaHint(goal)?.uri;
  const input = { apiId, application, where, select, limit,
    ...(uri && select.length <= 12 && { formulaUri: uri }) };
  return { tool: 'product_tools', arguments: { runId, operation: 'flagship_api_read', args: input } };
}

// A shortened goal may have lost the object name. Return an incomplete
// template, not an executable guess. Only expose an id already selected
// by the caller or needed for an explicitly identified formula.
function suggestSupplement(page, { runId, apiId, application, where, hint }, id) {
  const fields = page.apiMissing.filter(name => hint?.fields.length ? hint.fields.includes(name) :
    !(page.relatedFlags && flags.includes(name)));
  if (!runId || fields.length > 12) return;
  const call = (operation, args) => ({ tool: 'product_tools', arguments: { runId, operation, args } });
  if (hint) {
    if (fields.length) page.nextCall = call('flagship_formula_query',
      { uri: hint.uri, key: 'id', value: String(id), fields });
    return;
  }
  if (Object.hasOwn(page.rows[0], 'id')) {
    page.supplementTemplate = call('flagship_formula_query', { key: 'id', value: String(id), fields });
  } else if (apiId) {
    page.supplementTemplate = call('flagship_api_read', { apiId, application, where, select: fields });
  }
}

const matchGuidance = {
  empty: '已按精确条件查询，接口返回空列表。直接回答本次匹配 0 条，不取消筛选、不换编码做对照，不推断全库。',
  mismatch: '返回记录的定位键均与原条件不符，只能说本页没有匹配。不要取其他记录、放宽条件或重查。',
  unverified: '缺少定位键或有效列表，或分页信息有矛盾。只报告已核实的行和证据缺口，不能判定不存在，不查其他编码作对照。'
};

// Only a one-to-one, untrimmed gateway response can supply an id to the
// formula layer. Returning false, zero, an empty string or null is evidence.
async function readPage(input, pagination, plan, supplement) {
  const { where = {}, select, limit = 10, formulaUri } = plan;
  const records = input ?? [];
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
  if (rows.length !== records.length) page.unmatched = records.length - rows.length;
  if (keys.length) {
    // Zero projected rows alone cannot distinguish a real empty response
    // from a page whose keys are absent or which contradicts its totals.
    const uncheckable = page.unmatched && records.some(row => keys.some(k => at(row, k) == null));
    const incomplete = input === null || uncheckable ||
      (!records.length && (Number(pagination.recordCount) > 0 || Number(pagination.pageCount) > 1)) ||
      (pagination.recordCount != null && Number(pagination.recordCount) < records.length);
    const status = incomplete ? 'unverified' : rows.length ? 'matched' : records.length ? 'mismatch' : 'empty';
    page.match = { keys, received: records.length, status };
    if (status === 'unverified' || status === 'mismatch') page.ok = false;
    if (status !== 'matched') page.next = matchGuidance[status];
  }
  if (!rows.length || !missing.length) return page;
  page.apiMissing = missing;
  if (rows.length === 1) {
    const related = relatedFlags(rows[0], missing);
    if (related) page.relatedFlags = related;
  }
  if (page.match?.status === 'unverified') return page;
  const id = at(rows[0], 'id');
  if (!keys.length || records.length !== 1 ||
      (pagination.recordCount != null && Number(pagination.recordCount) !== 1) ||
      (pagination.pageCount != null && Number(pagination.pageCount) !== 1) ||
      (pagination.recordCount == null && Number(pagination.pageSize) === 1) ||
      !(typeof id === 'string' && id.trim() || Number.isSafeInteger(id))) {
    page.ok = false;
    page.next = '保留已返回字段。缺项不等于空值；确认对象和唯一记录 id 后才可用旗舰版公式补查。';
    return page;
  }
  if (!formulaUri) {
    page.ok = false;
    suggestSupplement(page, plan, id);
    return page;
  }
  page.formula = await supplement({ uri: formulaUri, key: 'id', value: String(id), fields: missing });
  // One failed expression does not invalidate another field. Show a null
  // receipt explicitly and never expose a failed expression's placeholder.
  page.supplemented = {};
  const unresolved = [];
  for (const name of missing) {
    const result = page.formula?.results?.find(item => item.field === name)?.result;
    if (result?.isSuccess === true && Object.hasOwn(result, 'excuteResult')) {
      page.supplemented[name] = result.excuteResult;
    } else unresolved.push(name);
  }
  if (unresolved.length) {
    page.ok = false;
    page.unresolved = unresolved;
  }
  return page;
}

// The service persists a full observation but can return a short preview.
// One verbose CLI error must not hide another field's confirmed value.
function readProjection({ result: full, executionId }) {
  const { results, timings } = full.formula;
  const fields = results.map(({ field, result, cliMs }) => ({
    field, cliMs, result: result?.isSuccess === true && Object.hasOwn(result, 'excuteResult')
      ? { isSuccess: true, excuteResult: result.excuteResult }
      : { isSuccess: false, errorMessage: typeof result?.errorMessage === 'string' ? result.errorMessage.slice(0, 180) : undefined }
  }));
  return { ...full, formula: { results: fields, timings, rawExecutionId: executionId } };
}

function readNext(reply) {
  if (reply.result?.truncated) return '本次只有截断预览，按原 executionId 核对完整记录；不要据预览推断缺项。';
  if (reply.state === 'running' || reply.state === 'queued') return '按原 executionId 用 run_get 查状态，不重发。';
  if (reply.state && reply.state !== 'succeeded') {
    return '本次读取未完成，检查错误和缺项；身份或权限失败即停，不切换身份或重发相同请求。';
  }
  if (reply.result?.next && (reply.result.match || reply.result.count === 0)) return reply.result.next;
  if (reply.result?.nextCall) return '核对对象后只用结果里的 nextCall 补缺，不重查主记录。relatedFlags 按实际标志名判断，停用标志 false 表示未停用。';
  if (reply.result?.supplementTemplate) {
    const direct = reply.result.supplementTemplate.arguments.operation === 'flagship_formula_query';
    const fill = direct ? 'args.uri 填对象全名，args.fields' : 'args.formulaUri 填对象全名，args.select';
    return '未返回不等于空值。若原题给了补查对象全名，用同一 run 的 product_tools，照 supplementTemplate 补齐参数：' +
      fill + ' 只列原题待补字段。不要重开 run 或搜索对象目录。没有已知对象则报告缺项。' +
      (reply.result.relatedFlags ? '停用标志 false 表示未停用。' : '');
  }
  if (reply.result?.relatedFlags || reply.result?.supplemented) {
    return 'rows 是接口值，relatedFlags 按实际标志名判断（停用标志为 false 表示未停用），不是同名列。supplemented 是按记录 id 补查成功的字段，null 表示已查到空值；即使其他字段失败也要分别答复。只读不用交接。';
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
  if (view === 'catalog') return { candidates, catalogEvidence: route.catalogEvidence,
    ...(route.unresolvedObjects && { unresolvedObjects: route.unresolvedObjects }),
    ...(route.candidateCount && { candidateCount: route.candidateCount }),
    next: '只查授权目录到此结束。以本次 runId、catalogEvidence 和候选路径为据；不生成 executionId，无需 run_get 或交接。' };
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

module.exports = { readFields, planRead, readPage, inlineLookup, readNext, suggestedRead, formulaHint, recoverProjection, readProjection, keyedStart };
