'use strict';

const { DEFAULT_EDITION, productEdition, isAdvancedEdition } = require('./product-edition');
const { supportsYonbuilder } = require('./yonbuilder-specialties');
const { specialties, specialistBrief } = require('./business-routing');

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');

const defaultGroups = {
  config_sync: ['snapshot', 'preview', 'apply'],
  metadata: ['yonbuilder_app_list', 'yonbuilder_app_get', 'yonbuilder_bizobj_list', 'yonbuilder_page_list'],
  fields: ['yonbuilder_field_get', 'yonbuilder_field_preview', 'yonbuilder_field_set'],
  page: ['yonbuilder_open', 'yonbuilder_current_page'],
  designer: ['yonbuilder_designer_action', 'yonbuilder_design_knowledge'],
  rule: ['yonbuilder_interaction_rule'],
  workflow: ['yonbuilder_workflow', 'workflow_bill_predict'],
  cli: ['yonbuilder_cli']
};

const advancedGroups = {
  ncc_config: ['ncc_template_list', 'ncc_config_snapshot', 'ncc_config_preview', 'ncc_config_apply', 'ncc_baseline_read', 'ncc_baseline_diff'],
  ncc_core: ['ncc_session', 'ncc_session_check', 'ncc_open_menu', 'ncc_query', 'ncc_inspect', 'ncc_search_node', 'ncc_open', 'ncc_ajax', 'ncc_fx_query', 'ncc_fx_read'],
  ncc_opening: ['ncc_gl_opening_totals', 'ncc_fa_cards_summary', 'ncc_arap_opening_summary'],
  ncc_master: ['ncc_master_query'],
  ncc_openapi: ['ncc_api_catalog', 'ncc_api_describe', 'ncc_api_query', 'ncc_api_execute',
    'ncc_api_find', 'ncc_api_bills', 'ncc_api_partners']
};

const MISSING_EDITION = '当前 run 未确定产品版本。若已知版本，用新的 requestId 调用 run_begin，将产品类别传入顶层 domain_tag，再用新的 runId 查询。';

function editionRoute(run, yonbuilderActions = Object.keys(defaultGroups)) {
  const edition = run?.domain_tag;
  if (!edition) {
    return {
      edition: null,
      editionRequired: true,
      recommendedDefault: DEFAULT_EDITION,
      productToolActions: [],
      next: '普通网页直接用 browser_run.web，不需要产品版本。仅 product_tools 需要版本。' + MISSING_EDITION
    };
  }
  if (isAdvancedEdition(edition)) {
    return {
      edition: productEdition(edition),
      productToolActions: Object.keys(advancedGroups),
      operations: { ...advancedGroups },
      guide: 'ncc-fastpath.md',
      next: '业务数据优先用 product_tools(action:"ncc_openapi")。ncc_api_catalog 按领域、模块、对象查动作，ncc_api_describe 看参数。查询用 ncc_api_query，新增、修改等用 ncc_api_execute 后查询回读。应收应付和客商可直接查 ncc_api_bills、ncc_api_partners。模板与配置用 ncc_config。网页用 ncc_core：已绑定 UAT 用 ncc_session 进入，ncc_open_menu → ncc_inspect → ncc_query → ncc_inspect；其他控件用 browser_run.web。期初及网页档案核对用 ncc_opening、ncc_master。'
    };
  }
  if (supportsYonbuilder(edition)) {
    return {
      edition: productEdition(edition),
      productToolActions: yonbuilderActions,
      next: '按业务动作调用 product_tools(action:"config_sync"|"fields"|...) 或匹配 script_find 流程。'
    };
  }
  return { edition, productToolActions: [], next: '使用 browser_run.web 操作网页，或用 script_find 匹配已有流程。' };
}

function advancedAction(intent) {
  if (/登录|会话|网页|菜单|工作台|列表查询|读页/.test(intent)) return 'ncc_core';
  if (/Open\s*API|业务接口|接口目录/i.test(intent)) return 'ncc_openapi';
  if (/配置|模板|辅助核算|系统参数|基线|快照|预演|差异|自定义项/.test(intent)) return 'ncc_config';
  if (/期初/.test(intent)) return 'ncc_opening';
  if (/汇兑损益/.test(intent)) return 'ncc_core';
  if (/业务数据|单据|凭证|订单|入库|出库|应付|应收|付款单|收款单|总账|固定资产|基础数据|档案|客商|客户|供应商|银行账户|部门|人员|科目|收支项目|成本中心|计量单位/.test(intent)) return 'ncc_openapi';
  return 'ncc_core';
}

function catalogLookup(run) {
  const intent = run.scriptContext?.intent || run.goal;
  if (run.criteria.length) return;
  const onlyLookup = /(?:只|仅).{0,12}(?:查|列|看|发现).{0,48}(?:入口|目录|操作|参数)/.test(intent);
  const listRequest = /^(?:列出|列举)[^。；]*(?:入口|目录|入口名称|所需参数)[。？]?$/.test(intent);
  if (!onlyLookup && !listRequest) return;
  if (isAdvancedEdition(run.domain_tag)) {
    const action = advancedAction(intent);
    return { tool: 'product_tools', arguments: { runId: run.runId, action } };
  }
  if (!supportsYonbuilder(run.domain_tag)) return;
  let action;
  if (/(?:字段.{0,16}(?:必填|预演|修改|读取)|(?:读取|查看|预演|修改).{0,6}字段)/.test(intent)) action = 'fields';
  else if (/设计器|原生动作/.test(intent)) action = 'designer';
  if (action) return { tool: 'product_tools', arguments: { runId: run.runId, action } };
}

function productCatalog(register, service, toolset) {
  const groups = service.yoncodeCleanup
    ? {
        ...defaultGroups,
        rule: [...defaultGroups.rule, 'yonbuilder_interaction_rule_get'],
        workbench: ['asp_workbench_open_node', 'asp_workbench_query_templates', 'asp_workbench_query_general_applications'],
        template: ['asp_ui_template_update_field', 'asp_ui_template_verify_batch'],
      } : { ...defaultGroups };
  if (service.clientContext?.role === 'dsh') delete groups.workflow;
  const allGroups = { ...groups, ...advancedGroups };
  const operations = new Map();
  require('./config-sync').registerSync(operations, service, readProductTools);
  require('./ncc-core').registerNccCore(operations, service);
  require('./ncc-openapi').registerOpenApi(operations, service);
  require('./ncc-config').registerNccConfig(operations, service);
  register('product_tools', '用于定向目录查询或调用已知高效原生操作。核对同一 PC 模板多个字段时只调一次 config_sync/snapshot，select 传 dataSource、fields 和可选 expected（visible/required/editable），无需逐字段查询。已定位批量变更用 config_sync 先 preview；不要反复枚举目录或逐字段点按。未知字段主键/保存契约才定向查询 fields、designer、workbench 或 template。只查目录时传 {runId, action}，拿到所需操作和参数即可，不调用具体操作或 run_finish。查设计资料：传 {runId, action:"designer", operation:"yonbuilder_design_knowledge", args:{query:"组件与问题"}}。', {
    runId: z.string().min(1),
    action: z.string().min(1).optional().describe('当前版本可用的 action 分组，见 run_begin.editionRoute 或 product_tools({runId})。'),
    specialist: z.enum(Object.keys(specialties)).optional(),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }, readProductTools);
  async function readProductTools({ runId, action, specialist, operation, args }) {
    const run = service.run(runId);
    const edition = run.domain_tag;
    const supported = supportsYonbuilder(edition);
    const advanced = isAdvancedEdition(edition);
    const availableActions = advanced ? Object.keys(advancedGroups) : (supported ? Object.keys(groups) : []);
    if (!action && operation === undefined && args === undefined) {
      if (advanced) {
        return {
          edition,
          actions: availableActions,
          next: `调用 product_tools({runId:${JSON.stringify(runId)},action:${JSON.stringify(advancedAction(run.scriptContext?.intent || run.goal))}}) 查看参数契约。`
        };
      }
      if (!supported) {
        return {
          edition,
          ...(!edition ? { editionRequired: true, message: MISSING_EDITION } : {}),
          actions: [],
          operations: [],
          next: 'script_find'
        };
      }
      if (specialist) return { edition, ...specialistBrief(specialist, service.yoncodeCleanup) };
      return { edition, intent: run.scriptContext?.intent || run.goal,
        guidance: '按用户要达到的业务结果自行分工，不向用户展示分类或要求选智能体。复合需求按步骤组合；普通查询直接用基础操作。只在业务结果本身不明确时询问，例如超限是仅提示、禁止保存还是转主管审批。需要详细步骤时用 specialist 读取 MCP 内置指引。写入、导入、发布仍需对应授权。',
        specialties: Object.fromEntries(Object.entries(specialties).map(([key, entry]) => [key, entry.scope])),
        actions: Object.keys(groups) };
    }
    let resolvedAction = action;
    if (!specialist && !resolvedAction && operation) {
      const owners = availableActions.filter(a => allGroups[a].includes(operation));
      if (owners.length === 1) resolvedAction = owners[0];
    }
    if (specialist || !resolvedAction) throw Object.assign(new Error('Use specialist alone, or action for an operation.'), { code: 'INVALID_ARGUMENT' });
    if (!Object.hasOwn(allGroups, resolvedAction)) {
      throw Object.assign(new Error(`Unknown action${availableActions.length ? '; available for this edition: ' + availableActions.join(', ') : ''}.`), { code: 'INVALID_ARGUMENT' });
    }
    const names = availableActions.includes(resolvedAction) ? allGroups[resolvedAction] : [];
    if (operation === undefined && args === undefined) {
      const entries = names.map(name => {
        const { description, schema } = operations.get(name);
        return { operation: name, description, inputSchema: zodToJsonSchema(schema) };
      });
      let lookupResult = {};
      if (entries.length) {
        const example = `product_tools(${JSON.stringify({ runId, action: resolvedAction })})`;
        const parameters = entries.map(({ operation, inputSchema }) =>
          `${operation}：${inputSchema.required?.length ? '必填 ' + inputSchema.required.join('、') : '无固定必填项'}`);
        lookupResult = { example,
          ...(resolvedAction === 'config_sync' ? { guidance: 'snapshot reads template fields. Preview exact changes before apply. Use a unique requestId per batch. Never replay an uncertain write. UDFs use the profile-bound designer.' } : {}),
          ...(resolvedAction === 'designer' ? { scope: '离线 operation 契约', pageActions: '未观察页面。此目录没有页面已注册的 ai.* 名称及参数；仅已打开且获授权的页面才能枚举。' } : {}),
          ...(resolvedAction === 'ncc_openapi' ? { guidance: '先 ncc_api_catalog 逐层传 path，或按 keyword、kind 直达动作；用 ncc_api_describe 按 apiId 看授权和参数。只读查询也可 ncc_api_find → ncc_api_query；应收应付和客商直接用 ncc_api_bills、ncc_api_partners。新增、修改等用 ncc_api_execute，另查原记录验收。结果不明先查原执行，不重放。拒绝时不换身份。' } : {}),
          ...(resolvedAction === 'ncc_config' ? { guidance: '模板设置页用 ncc_template_list 按应用查页面和模板级次。实时字段用 ncc_config_snapshot（传 select 只回目标项）；批量写入先 ncc_config_preview 再 ncc_config_apply（带 confirmHost、一次性 requestId 账本与独立回读）；用 ncc_baseline_diff 核验范围。' } : {}),
          ...(resolvedAction === 'ncc_core' ? { guidance: '绑定 UAT 用 ncc_session，结果不明只查 ncc_session_check；ncc_open_menu 按全名点击，ncc_query 执行文本筛选，均需 requestId。ncc_inspect 独立回读活动页签、条件、列和弹窗。汇兑损益用 ncc_fx_query → ncc_fx_read。检索和直达用 ncc_search_node / ncc_open；ncc_ajax 仅白名单查询允许 mode:"read"。' } : {}),
          ...(resolvedAction === 'ncc_opening' ? { guidance: '高级版期初零选择器回读：总账期初走 getInit.do，固资卡片走 querylist.do，AR/AP/期初付款单/期初收款单自动打开节点并支持分体表格与 React Fiber 直读。缺少金额或总条数时严格报错，不静默补 0 或误判 complete。' } : {}),
          ...(resolvedAction === 'ncc_master' ? { guidance: '高级版基础数据只读直查（免 OpenAPI 密钥）：复用浏览器登录态走已验证同源只读 .do 接口，支持客户、供应商、银行账户、部门、人员、会计科目、辅助核算项、自定义档案、收支项目与成本中心。返回 observationId 可直接用于 run_finish 验收。' } : {}),
          catalogAnswer: [`只查目录的调用：${example}。此调用只传 runId 和 action，不传 operation 或 args。`, ...parameters].join('\n'),
          next: '只查入口且已找到所需操作时，直接答复。示例引用目录调用；inputSchema 描述的是具体 operation 的参数。' +
            (resolvedAction === 'fields' ? '用户只问入口和必填项时引用 catalogAnswer 即可。不推断枚举的业务含义或参数值。' : '') };
      }
      return { edition, ...lookupResult, operations: entries,
        ...(!names.length ? { ...(availableActions.length ? { availableActions } : {}), next: availableActions.length ? 'product_tools' : 'script_find' } : {}),
        ...(!edition ? { editionRequired: true, message: MISSING_EDITION } : {}) };
    }
    if (!names.includes(operation) || args?.runId !== undefined && args.runId !== runId) {
      throw Object.assign(new Error(!edition ? MISSING_EDITION : 'Operation outside the selected run, edition or action.'), { code: 'INVALID_ARGUMENT' });
    }
    const { schema, method } = operations.get(operation);
    const cleanedArgs = args && typeof args === 'object' ? { ...args } : {};
    if (cleanedArgs.operation === operation) delete cleanedArgs.operation;
    const parsed = schema.safeParse(schema.shape.runId ? { ...cleanedArgs, runId } : cleanedArgs);
    if (!parsed.success) throw Object.assign(new Error(parsed.error.message), { code: 'INVALID_ARGUMENT' });
    return method(parsed.data, run.scriptContext?.intent || run.goal);
  }
  function add(name, description, shape, method, resultSchema) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
    if (toolset === 'all') register(name, description, shape, method, resultSchema);
  }
  function expose(name, description, shape, method, resultSchema) {
    add(name, description, shape, method, resultSchema);
    if (toolset !== 'all') register(name, description, shape, method, resultSchema);
  }
  return { read: readProductTools, add, expose, yonbuilderActions: () => Object.keys(groups) };
}

module.exports = { productCatalog, catalogLookup, editionRoute };
