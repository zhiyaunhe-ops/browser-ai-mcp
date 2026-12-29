'use strict';

const fs = require('node:fs');
const { apiScope, loadCatalog } = require('./flagship-openapi');
const { classify } = require('./flagship-contract');
const { objects, normalizeObject, readCandidates } = require('./flagship-search');
const { keyedStart } = require('./flagship-plan');

const WRITE_ACTION_MAP = [
  [/退回|驳回|打回|\b(reject|return)\b/i, ['reject', 'return', 'procesinstances/reject']],
  [/批量审批|审批通过|通过流程|审核通过|审批|审核|\b(approve|audit)\b/i, ['approve', 'audit', 'tasks/batch']],
  [/停用|禁用|作废|\b(disable|stop|deactivate|cancel)\b/i, ['stop', 'disable', 'hiden', 'deactivate']],
  [/启用|激活|\b(enable|unstop|activate)\b/i, ['enable', 'unstop', 'activate']],
  [/状态|\bstatus\b/i, ['status', 'hiden', 'stop', 'enable', 'stopenable']],
  [/删除|\b(delete|remove)\b/i, ['delete', 'batchdelete', 'remove']],
  [/修改|更新|编辑|变更|\b(update|modify|edit|change)\b/i, ['update', 'modify', 'save', 'hiden']],
  [/新增|新建|创建|保存|写入|提交|\b(create|add|save|submit|insert)\b/i, ['save', 'add', 'create', 'submit', 'batchsave']]
];

// Parse the requested action, not the process instructions that a client
// may append to the question. Never strip a negative data predicate such
// as “没有银行信息的客户”, or alter the stored goal or acceptance criteria.
const denial = /(?:严禁|禁止|不得|不要|请勿|勿|别|不需(?:要)?|不用|无需|不必|不)/;
const denied = action => new RegExp(denial.source + action.source, 'g');
const excludedActions = [
  denied(/(?:打开|开|走|进入|访问|使用|用)[^，。；,;]{0,10}(?:页面|网页|浏览器|工作台|列表页)/),
  denied(/(?:是|属于|做|进行|进入|登记|设置|添加|发起|要求)?(?:正式|业务|页面)?验收(?:条件|流程|步骤|任务|标准)?(?=[、,，。;；\s或及和]|$)/),
  denied(/(?:查(?:询|看)?|读(?:取)?|获取|返回|展示|输出)(?:银行(?:信息|账号|账户|卡|资料)?|开户行)(?=[、,，。;；\s或及和]|$)/),
  denied(/(?:进行|执行|做)?(?:任何)?(?:业务)?(?:(?:修改|更新|保存|写入|删除|提交|新增|新建|创建)(?:[、,，/或及和与]\s*)?)+(?:任何)?(?:业务)?(?:数据|记录|配置)?/)
];

function stripNegations(goal) {
  let subject = goal
    .replace(/配置(?:账号|身份|角色)/g, '')
    .replace(/(?:UAT|旗舰版)\s*配置环境(?=[，,。；;\s]|$)/gi, '')
    .replace(/(?:不要|不含|排除)(?:部门树|部门平铺列表|供应商分类|批量接口|报账模块|财务模块|列表)(?:[、或](?:列表|批量接口))*/g, '');
  for (const pattern of excludedActions) subject = subject.replace(pattern, '');
  return subject;
}

const EXCLUDE_UI_OR_CONFIG = /页面|网页|浏览器|工作台|菜单|验收|登录|权限|配置|模板|设计|规则|联动|元数据|快照|入口|工具目录|预演|审批流|流程模型|流程版本|\b(page|screen)\b/i;
const EXCLUDE_FORMULA_CONFIG = /(?:配置|定义|编写|修改|校验|计算|联动)公式|公式(?:规则|配置|语法|文档)/;
const READ_VERBS = /查|找|搜|列出|取数|读取|获取|有没有|多少|核对|核查|核实|检索|\b(find|list|search|lookup|get|query)\b/i;
const WRITE_VERBS = /新增|新建|创建|修改|更新|保存|写入|删除|提交|启用|停用|禁用|退回|驳回|打回|审批通过|批量审批|通过流程|审核|作废|改状态|\b(create|change|update|modify|delete|save|submit|approve|audit|reject|enable|disable)\b/i;

function matchObjects(intent) {
  const matches = objects.filter(([name, keyword]) => {
    let text = intent;
    if (name === '报销单') text = text.replace(/(?:差旅|费用)报销单/g, '');
    if (name === '单据') text = text.replace(/(?:报销|借款|还款|付款|收款|应收|应付|销售订|采购订)单/g, '');
    if (keyword === 'Expense Bill') text = text.replace(/\btravel expense bills?\b/ig, '');
    if (name === '报销单') return text.includes(name);
    return text.includes(name) || new RegExp('\\b' + keyword + 's?\\b', 'i').test(text);
  });
  // If workflow/approval action verbs appear without another specific object, map to Approval Task.
  if (!matches.length && /审批通过|批量审批|通过流程|退回.{0,8}(?:制单人|节点|草稿)|待办任务|审批历史|未来审批人/.test(intent)) {
    return objects.filter(([name]) => name === '审批任务');
  }
  return matches;
}

// Bilingual column labels describe the projection, not a condition or a
// command. Keep the original subject for field suggestions and routing.
function actionWords(subject) {
  return subject
    .replace(/(编码|编号|单号)\s*(?:code|billNo)\b(?=\s*(?:[、,，/。;；]|和|及|与|字段|$))/gi, '$1')
    .replace(/(?:(?:是否|有无)(?:已)?(?:启用|停用|禁用)|(?:启用|停用|禁用)(?:状态|标志))(?:\s*(?:enable|disable)\b(?=\s*(?:[、,，/。;；]|字段|$)))?/gi, '状态')
    .replace(/\b(?:id|code|name)\s*[/、,，]\s*(?:enable|disable)\b(?=\s*(?:[/、,，]|字段|$))/gi, '字段');
}

function apiIntent(goal, view) {
  const intent = normalizeObject(stripNegations(goal));
  if (EXCLUDE_UI_OR_CONFIG.test(intent) || EXCLUDE_FORMULA_CONFIG.test(intent)) return;
  const definition = view === 'definition' || /接口定义|请求|入参|必填|声明|定位参数|查定义|接口.{0,12}参数|按.{0,6}单号.{0,10}直查/.test(intent);
  const paths = !definition && (view === 'catalog' || /授权目录|只查目录|目录(?:查询|搜索|检索)|接口名|查询路径|接口路径|目录标题|已授权.{0,18}(?:路径|标题)/.test(intent));
  if (!definition && !paths && /目录|参数/.test(intent)) return;
  const verbs = actionWords(intent);
  const isWrite = WRITE_VERBS.test(verbs) || /(?:编辑|变更|调整|设置).{0,12}(?:启用|停用|禁用)(?:状态|标志)/.test(intent);
  const isRead = !isWrite && (view === 'rows' || READ_VERBS.test(intent) || /取.{0,16}(?:前|第).{0,4}条/.test(intent) || definition || paths);
  if (!isRead && !isWrite) return;
  const matches = matchObjects(intent);
  if (!matches.length || (matches.length > 1 && !definition && !paths)) return;
  const [name, keyword, aliases] = matches[0];
  if (isRead) {
    const partner = name === '客户' || name === '供应商';
    const bankInfo = partner && /银行|开户行|银行卡|\bbank(?:ing)?\b/i.test(intent);
    if (bankInfo && /(?:没有|无|未|缺|不含|为空|空白)|\b(without|missing|no)\b/i.test(intent)) return;
    const detail = /详情|明细|单条详情|\bdetails?\b/i.test(intent);
    const list = /列表|平铺|分页|前\s*\d+\s*条/.test(intent);
    const keyed = /主键|按(?:内部)?(?:ID|编码|编号)|(?:编码|编号|单号)\s*[:：=]?\s*[A-Za-z0-9]|\b(?:primary key|by (?:id|code)|billNo)\b|\b(?:id|code)\s*[:：=]\s*\w/i.test(verbs);
    const shapes = bankInfo ? ['list'] : /部门树|树形|\btree\b/i.test(intent) ? ['tree'] :
      /批量(?:明细|详情)|\bbatch detail/i.test(intent) ? ['batchDetail'] :
      detail && !list ? ['detail'] : list && !detail ? ['list'] :
      detail || keyed || definition || paths ? ['detail', 'list'] : ['list'];
    const module = intent.match(/\b(EFI|RBSM|FI|PFC)\b/i)?.[1].toLowerCase();
    return { mode: 'read', name, keyword, bankInfo, detail, keyed, shapes, module, subject: intent,
      stage: definition ? 'definition' : paths ? 'catalog' : 'rows', objects: matches.map(([object]) => object),
      one: /一[个条家位笔张]|(?<!\d)1[个条家位笔张]|\b(one|a|an)\b/i.test(intent) };
  }
  const actionHints = [...new Set(WRITE_ACTION_MAP.flatMap(([re, hints]) => re.test(intent) ? hints : []))];
  return { mode: 'write', name, keyword, aliases, actionHints };
}

function readIntent(goal) {
  const parsed = apiIntent(goal);
  return parsed?.mode === 'read' ? parsed : undefined;
}

function writeCandidates(items, target) {
  const aliases = (target.aliases || [target.keyword.replaceAll(' ', '').toLowerCase()]).map(s => s.toLowerCase());
  const actions = target.actionHints || [];
  const workflowAction = actions.some(a => ['reject', 'procesinstances/reject', 'approve', 'tasks/batch'].includes(a));
  const scored = [];
  for (const { apiId, name, deprecated, contract: c, grants } of items) {
    if (deprecated || !grants?.length) continue;
    if (c && (!c.published || c.kind !== 'write')) continue;
    if (/\bquery\b|查询$/i.test(name || '')) continue;
    for (const g of grants) {
      if (!g.published || g.discarded || !g.path) continue;
      if (!c && classify({ name: name || g.name }) !== 'write') continue;
      const hay = ((name || '') + ' ' + g.path).toLowerCase();
      const objHit = aliases.some(a => hay.includes(a)) || hay.includes(target.name) || hay.includes(target.keyword.toLowerCase());
      const wfHit = workflowAction && /\/openapi\/runtime\/ext\/(tasks|procesinstances)\b/i.test(g.path);
      const actScore = actions.reduce((acc, hint) => acc + (hay.includes(hint) ? 1 : 0), 0);
      if (!objHit && !wfHit && !(target.name === '审批任务' && actScore > 0)) continue;
      if (actions.length && actScore === 0) continue;
      const score = (wfHit ? 8 : 0) + (objHit ? 4 : 0) + actScore * 4 - (/_copy\b/i.test(name || '') ? 2 : 0) - (/deletelog/i.test(g.path) ? 5 : 0);
      if (score >= 4) scored.push({ score, apiId, name, application: g.application, path: g.path, ...(c ? { method: c.method } : {}) });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 10).map(({ score: _, ...rest }) => rest);
}

function readRoute(run, target, service) {
  const scope = service && apiScope(service, run);
  const catalog = scope && fs.existsSync(scope.file) ? loadCatalog(scope.file) : null;
  const { keyword, name, mode } = target;
  const call = (operation, args) => ({ tool: 'product_tools', arguments: { runId: run.runId, operation, args } });

  if (mode === 'write') {
    const route = {
      action: 'flagship_openapi', intentKind: 'write', object: name, keyword,
      order: ['flagship_api_describe', 'flagship_api_execute', 'browser_run'],
      guidance: '变更/改状态/审批操作优先走已授权 OpenAPI：先用 flagship_api_describe 一次拉取候选接口定义核对必填参数与授权，确认后用唯一 requestId 调 flagship_api_execute，执行后另做独立查询回读；无对应已授权接口或接口缺能力时再降级页面。',
      executeExample: { operation: 'flagship_api_execute',
        args: { apiId: '<已核对的写接口 ID>', requestId: '<本次唯一请求键>', data: {} } }
    };
    if (!scope) {
      return { ...route, requires: 'browserRole', next: '执行' + name + '开放接口变更需用已获授权的 browserRole 登记。未指定身份，不读取账号目录。' };
    }
    if (!catalog) {
      return { ...route, start: call('flagship_api_sync', {}),
        next: '当前身份尚无授权目录。先同步授权，再检索已发布的写接口。' };
    }
    const hints = writeCandidates(catalog.items, target);
    const describeIds = [...new Set(hints.map(h => h.apiId))].slice(0, 4);
    const start = describeIds.length === 1
      ? call('flagship_api_describe', { apiId: describeIds[0] })
      : describeIds.length > 1
        ? call('flagship_api_describe', { apiIds: describeIds })
        : call('flagship_api_catalog', { keyword, granted: true });
    return {
      ...route,
      ...(catalog.summary.index ? {} : { indexPending: true }),
      ...(hints.length ? { candidates: hints } : {}),
      start,
      next: hints.length
        ? '已匹配候选已授权写接口。先用 start 一次查看实时入参与必填项，确认业务授权后再用唯一 requestId 调 flagship_api_execute 并独立回读。'
        : '未直接命中写接口候选。先用 start 在已授权目录按关键词检索，确认无对应接口后再降级页面。'
    };
  }

  const { bankInfo, one, stage, objects } = target;
  const route = { action: 'flagship_openapi', intentKind: 'read', object: name, keyword, stage,
    order: ['flagship_api_query', 'flagship_formula_query', 'browser_run'] };
  const query = { data: { pageIndex: 1, pageSize: 100 }, select: ['code', 'name'],
    ...(bankInfo ? { bankInfo: true } : {}), limit: one ? 1 : 10 };
  if (stage === 'rows') {
    route.formulaExample = { operation: 'flagship_formula_query',
      args: { uri: '<对象全名>', key: 'id', value: '<已知主键>', fields: ['code', 'name'] } };
    if (bankInfo) route.filter = '仅筛选返回页；缺少银行字段或本页未命中均不能判断全库没有。';
  }
  if (!scope) return { ...route, requires: 'browserRole',
    ...(stage === 'rows' && { example: { operation: 'flagship_api_query', args: { apiId: '<已授权列表 ID>', ...query } } }),
    next: '需用已获授权的 browserRole 登记。未指定身份，不读取账号目录。' };
  if (!catalog) return { ...route, start: call('flagship_api_sync', {}),
    next: '当前身份没有授权目录。确认允许同步后再同步。' };

  const candidates = objects.flatMap(object => readCandidates(catalog, { ...target, name: object }));
  const missing = objects.filter(object => !candidates.some(row => row.object === object));
  if (!catalog.summary.index) route.indexPending = true;
  if (missing.length) route.unresolvedObjects = missing;
  if (!candidates.length) return { ...route,
    start: call('flagship_api_catalog', { keyword, granted: true }),
    next: '未定位到指定对象与动作。只查同对象授权目录；列表不能代替明细，不必全量建索引。' };
  route.catalogEvidence = { source: 'published_grants', asOf: catalog.summary.asOf };
  route.candidates = candidates.slice(0, 10);
  if (candidates.length > 10) route.candidateCount = candidates.length;
  if (stage === 'catalog') return { ...route,
    next: '已返回当前身份的已发布路径和标题。仅查目录时以 runId、catalogEvidence 和路径为据，没有 executionId，不调用 run_get、查数或交接。多组候选分开列出。' };

  const ids = [...new Set(candidates.map(row => row.apiId))];
  const describe = ids.length === 1 ? { apiId: ids[0] } : { apiIds: ids.slice(0, 6) };
  if (stage === 'definition') return { ...route,
    start: call('flagship_api_describe', { ...describe, requestOnly: true }),
    ...(ids.length > 6 && { remainingApiIds: ids.slice(6) }),
    next: '按 start 查看请求定义，按应用和完整路径分组。只问定义则直接回答，不查业务数据。' };

  // A key in the goal is not proof of uniqueness. When a detail does not
  // support it, a list from the same business family can serve as a locator.
  const byCode = /(?:编码|编号|单号|\bcode\b)/i.test(target.subject) && !target.detail;
  const choices = candidates.filter(row => row.shape === (byCode ? 'list' : 'detail'));
  const possible = choices.length && target.keyed ? choices : candidates;
  if (possible.length === 1) {
    const [api] = possible;
    route.api = api;
    if (target.keyed) route.requiresFilter = true;
    if (api.shape === 'list' && byCode && !bankInfo) {
      const proposed = keyedStart(target.subject, api);
      if (proposed) return { ...route, start: call('flagship_api_read', proposed),
        next: '核对 start 里的条件、字段和对象。原题已给补查对象名时保留 formulaUri，直接一次查数；不需要先查目录或重开 run。' };
    }
    const firstRows = /(?:第一条|首条|首行|前\s*\d+\s*条)/.test(target.subject);
    if (firstRows && api.shape === 'list' && !bankInfo && !target.keyed &&
        /编码|名称|\bcode\b|\bname\b/i.test(target.subject)) {
      const select = [];
      if (/编码|\bcode\b/i.test(target.subject)) select.push('code');
      if (/名称|\bname\b/i.test(target.subject)) select.push('name');
      const limit = Number(target.subject.match(/前\s*(\d+)\s*条/)?.[1] || 1);
      if (limit && limit <= 100) return { ...route, start: call('flagship_api_read',
        { apiId: api.apiId, application: api.application, select, limit }),
      next: '核对目标字段和过滤条件后直接用 start，自动处理请求层级和分页。只要本页结果就直接答复。' };
    }
    if (api.method && api.shape === 'list' && !target.keyed) return { ...route,
      next: '用 start，按目标补充条件及 select；offset 只在当前页生效。',
      start: call('flagship_api_query', { apiId: api.apiId, application: api.application, ...query }) };
  } else if (possible.every(row => row.method)) {
    return { ...route, next: '有多个已发布接口或应用。先确认完整路径和应用，不自动换应用。' };
  }
  return { ...route, start: call('flagship_api_describe', describe),
    next: '用 start 核对请求。按原始字段名传 where、select 给 flagship_api_read；无法直查时先用同应用同路径组列表定位，唯一命中后按主键补查。' };
}

module.exports = { readIntent, apiIntent, readRoute };
