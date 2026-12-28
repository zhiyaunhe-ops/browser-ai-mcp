'use strict';

const { productEdition } = require('./product-edition');
const { advancedBindingFile } = require('./cli-login-env');

const release = require('./openapi-release');

const groups = {
  ncc_config: ['ncc_template_list', 'ncc_config_snapshot', 'ncc_config_preview', 'ncc_config_apply', 'ncc_baseline_read', 'ncc_baseline_diff'],
  ncc_core: ['ncc_session', 'ncc_session_check', 'ncc_open_menu', 'ncc_query', 'ncc_inspect', 'ncc_search_node', 'ncc_open', 'ncc_ajax', 'ncc_fx_query', 'ncc_fx_read'],
  ncc_opening: ['ncc_gl_opening_totals', 'ncc_fa_cards_summary', 'ncc_arap_opening_summary'],
  ncc_master: ['ncc_master_query'],
  ncc_openapi: ['ncc_api_catalog', 'ncc_api_describe', 'ncc_api_query', 'ncc_api_execute',
    'ncc_api_find', 'ncc_api_bills', 'ncc_api_partners'],
  api_release: [release.operation]
};

const apiGroups = { ncc_openapi: groups.ncc_openapi };
const guidance = {
  api_release: release.guidance,
  ncc_openapi: '先 ncc_api_catalog 逐层传 path，或按 keyword、kind 直达动作；用 ncc_api_describe 按 apiId 看授权和参数。只读查询也可 ncc_api_find → ncc_api_query；应收应付和客商直接用 ncc_api_bills、ncc_api_partners。新增、修改等用 ncc_api_execute，另查原记录验收。结果不明先查原执行，不重放。拒绝时不换身份。',
  ncc_config: '模板设置页用 ncc_template_list 按应用查页面和模板级次。实时字段用 ncc_config_snapshot（传 select 只回目标项）；批量写入先 ncc_config_preview 再 ncc_config_apply（带 confirmHost、一次性 requestId 账本与独立回读）；用 ncc_baseline_diff 核验范围。',
  ncc_core: '绑定 UAT 用 ncc_session，结果不明只查 ncc_session_check；ncc_open_menu 按全名点击，ncc_query 执行文本筛选，均需 requestId。ncc_inspect 独立回读活动页签、条件、列和弹窗。汇兑损益用 ncc_fx_query → ncc_fx_read。检索和直达用 ncc_search_node / ncc_open；ncc_ajax 仅白名单查询允许 mode:"read"。',
  ncc_opening: '高级版期初零选择器回读：总账期初走 getInit.do，固资卡片走 querylist.do，AR/AP/期初付款单/期初收款单自动打开节点并支持分体表格与 React Fiber 直读。缺少金额或总条数时严格报错，不静默补 0 或误判 complete。',
  ncc_master: '高级版基础数据只读直查（免 OpenAPI 密钥）：复用浏览器登录态走已验证同源只读 .do 接口，支持客户、供应商、银行账户、部门、人员、会计科目、辅助核算项、自定义档案、收支项目与成本中心。返回 observationId 可直接用于 run_finish 验收。',
};

const noPage = /(?:不要|禁止|不得|无需|不)(?:打开|进入|启动|访问|使用|用|走|查|读)(?:任何|业务)?(?:网页|页面|浏览器|工作台)/;

function wantsPage(intent) {
  const target = intent.replace(noPage, '');
  return /网页|菜单|工作台|列表查询|读页|页面筛选|页面过滤/.test(target);
}

function actionFor(intent) {
  if (!noPage.test(intent) && release.matches(intent)) return 'api_release';
  if (/登录|会话/.test(intent) || wantsPage(intent)) return 'ncc_core';
  if (/Open\s*API|业务接口|接口(?:目录|定义|编码|参数)/i.test(intent)) return 'ncc_openapi';
  if (/配置|模板|辅助核算|系统参数|基线|快照|预演|差异|自定义项/.test(intent)) return 'ncc_config';
  if (/期初/.test(intent)) return 'ncc_opening';
  if (/汇兑损益/.test(intent)) return 'ncc_core';
  if (/业务数据|单据|凭证|订单|入库|出库|应付|应收|付款单|收款单|总账|固定资产|基础数据|档案|客商|客户|供应商|银行账户|部门|人员|科目|收支项目|成本中心|计量单位/.test(intent)) return 'ncc_openapi';
  return 'ncc_core';
}

// A negative page constraint applies to the whole run, not just its first
// recommendation. A later script_find cannot turn a data read into a login.
function apiOnly(goal) {
  return noPage.test(goal) && actionFor(goal) === 'ncc_openapi';
}

const billKinds = { 应付单: 'ap', 付款单: 'pay', 应收单: 'ar', 收款单: 'rec' };

function route(run, lookupOnly) {
  const intent = run.scriptContext?.intent || run.goal;
  const action = run.apiOnly ? 'ncc_openapi' : actionFor(intent);
  const available = run.apiOnly ? apiGroups : groups;
  const route = {
    edition: productEdition(run.domain_tag),
    productToolActions: Object.keys(available),
    operations: available,
    guide: 'ncc-fastpath.md',
    action, next: guidance[action]
  };
  const bills = Object.keys(billKinds).filter(name => intent.includes(name));
  if (action === 'ncc_openapi' && !lookupOnly && bills.length === 1 &&
      /查|行数|条数|多少/.test(intent) && !/定义|主键|必填|参数|修改|更新|删除|提交|撤回|收回|新增/.test(intent)) {
    route.next = '查' + bills[0] + '直接按 start 调用一次。organization 传用户给出的财务组织编码，不需要组织主键、枚举组织或另查接口定义。替换组织和日期后调用；只问行数传 limit:0。按回执的 edition、result.count、result.code 和 executionId 答复。';
    route.start = { tool: 'product_tools', arguments: { runId: run.runId, operation: 'ncc_api_bills',
      args: { kind: billKinds[bills[0]], organization: '<组织编码>', from: 'YYYY-MM-DD', through: 'YYYY-MM-DD',
        ...(/行数|条数|多少(?:条|行)/.test(intent) ? { limit: 0 } : {}) } } };
  } else if (action === 'ncc_openapi') {
    route.next = '查接口定义：product_tools 传 operation:"ncc_api_catalog"、args:{keyword:"业务对象名"}。用返回的 apiId 调 ncc_api_describe，查必填项加 requiredOnly:true。目录有完整定义就停止，不请求业务数据。' +
      (lookupOnly ? '' : '业务查询用 ncc_api_query；单据和客商可直接用 ncc_api_bills、ncc_api_partners。已授权修改用 ncc_api_execute，另查原记录验收。');
  } else if (action === 'ncc_core' && !lookupOnly && wantsPage(intent)) {
    if (!advancedBindingFile()) {
      route.next = '此客户端未绑定账号。仅在已有授权页面时先检查当前页面，需要登录就停止。';
      route.start = { tool: 'product_tools', arguments: { runId: run.runId, operation: 'ncc_inspect', args: {} } };
      return route;
    }
    route.next = '新开绑定工作台用下列调用，不传账号。已进入则按完整菜单名打开，读取筛选键，再筛选并独立回读。每步用同一 runId，按回执继续。';
    route.start = { tool: 'product_tools', arguments: { runId: run.runId, operation: 'ncc_session',
      args: { requestId: 'session-' + run.runId } } };
  }
  return route;
}

function create(service) {
  const operations = new Map();
  release.register(operations, service, 'advanced');
  require('./ncc-core').registerNccCore(operations, service);
  require('./ncc-openapi').registerOpenApi(operations, service);
  require('./ncc-config').registerNccConfig(operations, service);
  function overview(run) {
    const action = run.apiOnly ? 'ncc_openapi' : actionFor(run.scriptContext?.intent || run.goal);
    return { edition: run.domain_tag, actions: Object.keys(run.apiOnly ? apiGroups : groups),
      next: `调用 product_tools(${JSON.stringify({ runId: run.runId, action })}) 查看参数契约。` };
  }
  return { groups, operations, guidance, overview };
}

module.exports = { groups, apiGroups, apiOnly, actionFor, route, create };
