'use strict';

const fs = require('node:fs');
const { apiScope, loadCatalog } = require('./flagship-openapi');
const { contract } = require('./flagship-contract');

// Match business objects, not arbitrary occurrences of "query" in a design task.
const objects = [
  ['客户', 'Customer', ['customer', 'merchant']],
  ['供应商', 'Supplier', ['supplier', 'vendor']],
  ['员工', 'Employee', ['employee', 'staff']],
  ['部门', 'Department', ['department', 'dept', 'admindept']],
  ['物料', 'Material', ['material']],
  ['销售订单', 'Sales Order', ['salesorder']],
  ['采购订单', 'Purchase Order', ['purchaseorder']],
  ['应收单', 'Receivable Bill', ['receivablebill']],
  ['应付单', 'Payable Bill', ['payablebill']],
  ['付款单', 'Payment Bill', ['paymentbill']],
  ['收款单', 'Receipt Bill', ['receiptbill']],
  ['差旅报销单', 'Travel Expense Bill', ['travelexpensebill']],
  ['费用报销单', 'Expense Bill', ['expensebill']],
  ['报销单', 'Expense Bill', ['expensebill', 'billmanage', 'rbsm']],
  ['借款单', 'Loan Bill', ['loanbill']],
  ['还款单', 'Return Bill', ['returnbill']],
  ['费用项目', 'Expense Item', ['expenseitem']],
  ['角色', 'Role', ['role']],
  ['业务单元', 'Business Unit', ['orgunit', 'funcorg']],
  ['审批任务', 'Approval Task', ['tasks', 'procesInstances', 'historic-process-instances', 'procForecast']],
  ['单据', 'Document', ['billmanage', 'rbsm/api/bill']]
];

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

function stripNegations(goal) {
  return goal
    .replace(/配置账号/g, '')
    .replace(/(?:不要|勿|别|禁止|不需(?:要)?|不用|无需|不)(?:打开|走|进入|访问|使用|用).{0,10}(?:页面|网页|浏览器|工作台|列表页)/g, '')
    .replace(/(?:禁止|不要|勿|别|不)(?:任何)?(?:(?:修改|更新|保存|写入|删除|提交|新增|新建|创建)(?:[、,，/或及和与]\s*)?)+(?:任何)?(?:业务)?(?:数据|记录|配置)?/g, '');
}

const EXCLUDE_UI_OR_CONFIG = /页面|网页|浏览器|工作台|菜单|验收|登录|权限|配置|模板|设计|规则|联动|元数据|快照|入口|目录|接口定义|参数|必填|预演|审批流|流程模型|流程版本|\b(page|screen)\b/i;
const EXCLUDE_FORMULA_CONFIG = /(?:配置|定义|编写|修改|校验|计算|联动)公式|公式(?:规则|配置|语法|文档)/;
const READ_VERBS = /查|找|搜|列出|取数|读取|获取|有没有|多少|核对|核查|\b(find|list|search|lookup|get|query)\b/i;
const WRITE_VERBS = /新增|新建|创建|修改|更新|保存|写入|删除|提交|启用|停用|禁用|退回|驳回|打回|审批通过|批量审批|通过流程|审核|作废|改状态|\b(create|change|update|modify|delete|save|submit|approve|audit|reject|enable|disable)\b/i;

function matchObject(intent) {
  const matches = objects.filter(([name, keyword]) => {
    let text = intent;
    if (name === '报销单') text = text.replace(/(?:差旅|费用)报销单/g, '');
    if (name === '单据') text = text.replace(/(?:报销|借款|还款|付款|收款|应收|应付|销售订|采购订)单/g, '');
    if (keyword === 'Expense Bill') text = text.replace(/\btravel expense bills?\b/ig, '');
    return text.includes(name) || new RegExp('\\b' + keyword + 's?\\b', 'i').test(text);
  });
  if (matches.length === 1) return matches[0];
  // If workflow/approval action verbs appear without another specific object, map to Approval Task.
  if (!matches.length && /审批通过|批量审批|通过流程|退回.{0,8}(?:制单人|节点|草稿)|待办任务|审批历史|未来审批人/.test(intent)) {
    return objects.find(([name]) => name === '审批任务');
  }
  return null;
}

function apiIntent(goal) {
  const intent = stripNegations(goal);
  if (EXCLUDE_UI_OR_CONFIG.test(intent) || EXCLUDE_FORMULA_CONFIG.test(intent)) return;
  const isWrite = WRITE_VERBS.test(intent);
  const isRead = !isWrite && READ_VERBS.test(intent);
  if (!isRead && !isWrite) return;
  const matched = matchObject(intent);
  if (!matched) return;
  const [name, keyword, aliases] = matched;
  if (isRead) {
    const partner = name === '客户' || name === '供应商';
    const bankInfo = partner && /银行|开户行|银行卡|\bbank(?:ing)?\b/i.test(intent);
    if (bankInfo && /(?:没有|无|未|缺|不含|为空|空白)|\b(without|missing|no)\b/i.test(intent)) return;
    return { mode: 'read', name, keyword, aliases, bankInfo, one: /一[个条家位笔张]|(?<!\d)1[个条家位笔张]|\b(one|a|an)\b/i.test(intent) };
  }
  const actionHints = [...new Set(WRITE_ACTION_MAP.flatMap(([re, hints]) => re.test(intent) ? hints : []))];
  return { mode: 'write', name, keyword, aliases, actionHints };
}

function readIntent(goal) {
  const parsed = apiIntent(goal);
  return parsed?.mode === 'read' ? parsed : undefined;
}

function listMatchers(target) {
  const noun = target.keyword.replaceAll(' ', '');
  const pathAlts = (target.aliases || [noun.toLowerCase()]).join('|');
  const listPath = new RegExp('/(?:' + pathAlts + ')s?/(?:v\\d+/)?(?:newlist|list(?:V\\d+)?|page|queryByPage|tree|querydata|historic-process-instances)$', 'i');
  const listTitle = new RegExp('^(?:查询|query|get|search|custom|bulk)?(?:' + target.name + '|' + noun +
    ')(?:档案|基本信息|资料|信息|条件|archive|masterdata|information|info|file|profile|profiles|condition)?(?:分页列表|分页|列表|扁平|树|list|page|pagination|tree|inquiry)(?:查询|query|search|inquiry)?$', 'i');
  return { listPath, listTitle };
}

function candidates(items, target) {
  const { listPath, listTitle } = listMatchers(target);
  return items.flatMap(({ apiId, name, deprecated, contract: c, grants }) => {
    if (deprecated || !c?.published || c.kind !== 'query' || c.path.includes('{')) return [];
    const title = (c.name || name).replace(/[\s_-]/g, '');
    if (!listTitle.test(title) && !listPath.test(c.path)) return [];
    return grants.filter(g => g.published && !g.discarded && g.path === c.path)
      .map(({ application }) => ({ apiId, name, application, method: c.method, path: c.path }));
  });
}

function unindexedCandidates(items, target) {
  const { listPath, listTitle } = listMatchers(target);
  const unsafe = /delete|deletelog|save|update|create|add|remove|sync|disable|enable|audit|preservation|reject|approve|删除|保存|修改|新增|停用|启用|审核|同步|退回/i;
  return items.flatMap(({ apiId, name, deprecated, grants }) => {
    if (deprecated || !grants?.length || unsafe.test(name || '')) return [];
    const title = (name || '').replace(/[\s_-]/g, '');
    return grants
      .filter(g => g.published && !g.discarded && g.path && !g.path.includes('{') && !unsafe.test(g.path) &&
        (listTitle.test(title) || listPath.test(g.path)))
      .map(({ application, path }) => ({ apiId, name, application, path }));
  }).sort((a, b) => Number(/_copy\b/i.test(a.name || '')) - Number(/_copy\b/i.test(b.name || '')));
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
      if (!c) {
        const guessed = contract({ method: 'POST', path: g.path, published: true, name: name || g.name || '' });
        if (guessed.kind !== 'write') continue;
      }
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

  const { bankInfo, one } = target;
  const matches = catalog?.summary.index ? candidates(catalog.items, target) : [];
  const query = { data: { pageIndex: 1, pageSize: 100 }, select: ['code', 'name'],
    ...(bankInfo ? { bankInfo: true } : {}), limit: one ? 1 : 10 };
  const route = { action: 'flagship_openapi', intentKind: 'read', object: name, keyword,
    order: ['flagship_api_query', 'flagship_formula_query', 'browser_run'],
    guidance: '同页字段合并到 select；多页用 flagship_api_batch。仅在接口不覆盖且已知对象和键时用公式，最后才按需查页面。身份或授权失败就停止。',
    formulaExample: { operation: 'flagship_formula_query',
      args: { uri: '<对象全名>', key: 'id', value: '<已知主键>', fields: ['code', 'name'] } },
    ...(bankInfo ? { filter: 'bankInfo 在返回页内按非空银行名称或账号筛选，先筛选再限行。未返回银行字段或本页未命中，均不能判定全库没有。' } : {}) };
  if (matches.length === 1) {
    const [api] = matches;
    return { ...route, api, next: '用 start 查首批记录；按目标补充业务条件和 select。继续取数递增 data.pageIndex，offset 只在当前页内生效。',
      start: call('flagship_api_query', { apiId: api.apiId, application: api.application, ...query }) };
  }
  route.example = { operation: 'flagship_api_query', args: { apiId: '<已授权的' + name + '列表查询 ID>', ...query } };
  if (!scope) {
    return { ...route, requires: 'browserRole', next: '查询' + name + '档案需用已获授权的 browserRole 登记。未指定身份，不读取账号目录。' };
  }
  if (!catalog) {
    return { ...route, start: call('flagship_api_sync', {}),
      next: '当前身份尚无授权目录。先同步授权，随后按对象查已发布的查询接口。' };
  }
  if (!catalog.summary.index) {
    const hints = unindexedCandidates(catalog.items, target);
    const describeIds = [...new Set(hints.map(h => h.apiId))].slice(0, 3);
    return { ...route, indexPending: true, ...(hints.length ? { candidates: hints.slice(0, 10) } : {}),
      start: describeIds.length > 1
        ? call('flagship_api_describe', { apiIds: describeIds })
        : describeIds.length === 1
          ? call('flagship_api_describe', { apiId: describeIds[0] })
          : call('flagship_api_catalog', { keyword, granted: true }),
      next: hints.length
        ? '当前目录已有已授权接口但未全量建索引。优先用 start 一次查看 candidates 的实时入参（同时预热读取网关，无需全量 flagship_api_index），随后直接调 flagship_api_query。'
        : '当前目录尚未全量建索引。可先用 flagship_api_catalog 定位已授权查询接口并 describe/query，必要时再单独执行 flagship_api_index。' };
  }
  if (matches.length) return { ...route, candidates: matches.slice(0, 10),
    next: '多个接口或应用匹配。选用已确认的 apiId 和 application，不自动换应用。' };
  return { ...route, start: call('flagship_api_catalog', { keyword, kind: 'query', published: true, granted: true }),
    next: '未唯一定位标准列表。核对已授权的同对象查询，必要时按 apiId 查 flagship_api_describe。' };
}

module.exports = { readIntent, apiIntent, readRoute };
