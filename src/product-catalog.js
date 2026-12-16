'use strict';

const { DEFAULT_EDITION, productEdition, isAdvancedEdition } = require('./product-edition');

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');

const yonbuilderGroups = {
  config_sync: ['snapshot', 'preview', 'apply'],
  metadata: ['yonbuilder_app_list', 'yonbuilder_app_get', 'yonbuilder_bizobj_list', 'yonbuilder_page_list'],
  designer: ['yonbuilder_designer_action', 'yonbuilder_design_knowledge'],
  fields: ['yonbuilder_field_get', 'yonbuilder_field_preview', 'yonbuilder_field_set'],
  page: ['yonbuilder_open', 'yonbuilder_current_page'],
  rule: ['yonbuilder_interaction_rule'],
  cli: ['yonbuilder_cli']
};
const advancedGroups = {
  ncc_config: ['ncc_config_snapshot', 'ncc_config_preview', 'ncc_config_apply', 'ncc_baseline_read', 'ncc_baseline_diff'],
  ncc_core: ['ncc_search_node', 'ncc_open', 'ncc_ajax', 'ncc_inspect'],
  ncc_opening: ['ncc_gl_opening_totals', 'ncc_fa_cards_summary', 'ncc_arap_opening_summary'],
  ncc_master: ['ncc_master_query']
};
const groups = { ...yonbuilderGroups, ...advancedGroups };
const yonbuilderEditions = new Set(['YonBuilder', DEFAULT_EDITION]);

const supportsYonbuilder = edition => yonbuilderEditions.has(productEdition(edition));

const MISSING_EDITION_HINT = '当前 run 未确定产品版本（domain_tag 为空）。请用新的 requestId 调用 run_begin 并在首位显式传入 domain_tag（旗舰版/超级版填 "超级版和旗舰版"；高级版填 "高级版"；YonBuilder 填 "YonBuilder"），确认版本后再使用 product_tools。';

function actionsForEdition(edition) {
  if (typeof edition !== 'string' || !edition.trim()) return [];
  if (isAdvancedEdition(edition)) return Object.keys(advancedGroups);
  if (supportsYonbuilder(edition)) return Object.keys(yonbuilderGroups);
  return [];
}

function editionRoute(run) {
  const edition = run?.domain_tag;
  const productToolActions = actionsForEdition(edition);
  if (!edition) {
    return {
      edition: null,
      editionRequired: true,
      recommendedDefault: DEFAULT_EDITION,
      productToolActions: [],
      next: MISSING_EDITION_HINT
    };
  }
  if (isAdvancedEdition(edition)) {
    return {
      edition: productEdition(edition),
      productToolActions,
      operations: { ...advancedGroups },
      guide: 'ncc-fastpath.md',
      next: '已锁定高级版（NC Cloud）：先用 product_tools(action:"ncc_config") 查本地基线(ncc_baseline_read)或做定向配置快照/预演/受控批量应用(ncc_config_snapshot/preview/apply)；节点直达与结构化读页用 ncc_core，期初回读用 ncc_opening，基础数据直查用 ncc_master。'
    };
  }
  if (supportsYonbuilder(edition)) {
    return {
      edition: productEdition(edition),
      productToolActions,
      next: '按业务动作调用 product_tools(action:"config_sync"|"fields"|...) 或匹配 script_find 流程。'
    };
  }
  return { edition, productToolActions: [], next: 'script_find' };
}

function catalogLookup(run) {
  const intent = run.scriptContext?.intent || run.goal;
  if (run.criteria.length) return;
  const onlyLookup = /(?:只|仅).{0,12}(?:查|列|看|发现).{0,48}(?:入口|目录|操作|参数)/.test(intent);
  const listRequest = /^(?:列出|列举)[^。；]*(?:入口|目录|入口名称|所需参数)[。？]?$/.test(intent);
  if (!onlyLookup && !listRequest) return;
  if (isAdvancedEdition(run.domain_tag)) {
    const action = /配置|模板|辅助核算|系统参数|基线|快照|预演|差异|自定义项/.test(intent)
      ? 'ncc_config'
      : /期初|应付|应收|总账|固定资产/.test(intent)
        ? 'ncc_opening'
        : /基础数据|档案|客商|客户|供应商|银行账户|部门|人员|科目|自定义档案|收支项目|成本中心/.test(intent)
          ? 'ncc_master'
          : 'ncc_core';
    return { tool: 'product_tools', arguments: { runId: run.runId, action } };
  }
  if (!supportsYonbuilder(run.domain_tag)) return;
  let action;
  if (/(?:字段.{0,16}(?:必填|预演|修改|读取)|(?:读取|查看|预演|修改).{0,6}字段)/.test(intent)) action = 'fields';
  else if (/设计器|原生动作/.test(intent)) action = 'designer';
  if (action) return { tool: 'product_tools', arguments: { runId: run.runId, action } };
}

function productCatalog(register, service, toolset) {
  const operations = new Map();
  require('./config-sync').registerSync(operations, service, readProductTools);
  require('./ncc-core').registerNccCore(operations, service);
  require('./ncc-config').registerNccConfig(operations, service);
  register('product_tools', '按当前 run 已确认的 domain_tag 路由本版本专属快车道操作（未确认版本不开放配置/执行操作）。首次可仅传 runId 浏览可用 action，或传 runId+action 获取参数契约，再带 operation 和 args 调用。支持配置快车道时，优先离线查基线或用 snapshot 定向核对，批量变更先 preview 再 apply。', {
    runId: z.string().min(1),
    action: z.string().min(1).optional().describe('当前版本可用的 action 分组，见 run_begin.editionRoute 或 product_tools({runId})。'),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }, readProductTools);
  async function readProductTools({ runId, action, operation, args }) {
    const run = service.run(runId);
    const edition = run.domain_tag;
    const availableActions = actionsForEdition(edition);
    const missingEdition = !edition ? { editionRequired: true, message: MISSING_EDITION_HINT } : {};
    if (!action && operation === undefined && args === undefined) {
      return {
        edition,
        ...missingEdition,
        actions: availableActions,
        next: availableActions.length
          ? `调用 product_tools({runId:${JSON.stringify(runId)},action:${JSON.stringify(availableActions[0])}}) 查看参数契约。`
          : (!edition ? 'run_begin' : 'script_find')
      };
    }
    // Ergonomics: if caller supplied a unique operation for this edition without action, infer action cleanly.
    let resolvedAction = action;
    if (!resolvedAction && operation) {
      const owners = availableActions.filter(a => groups[a].includes(operation));
      if (owners.length === 1) resolvedAction = owners[0];
    }
    if (!resolvedAction || !Object.hasOwn(groups, resolvedAction)) {
      throw Object.assign(new Error(`Unknown or missing action${availableActions.length ? '; available for this edition: ' + availableActions.join(', ') : ''}.`), { code: 'INVALID_ARGUMENT' });
    }
    const names = availableActions.includes(resolvedAction) ? groups[resolvedAction] : [];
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
          ...(resolvedAction === 'designer' ? { scope: '离线 operation 契约', pageActions: '未观察页面。此目录没有页面已注册的 ai.* 名称及参数；仅已打开且获授权的页面才能枚举。' } : {}),
          ...(resolvedAction === 'ncc_config' ? { guidance: '高级版配置快车道：先用 ncc_baseline_read 零浏览器查本地基线；活查与定向核对用 ncc_config_snapshot（传 select 只回差异并自动落本地基线）；批量写入先 ncc_config_preview 再 ncc_config_apply（带 confirmHost、一次性 requestId 账本与独立回读）；变更后用 ncc_baseline_diff 核验越界范围。' } : {}),
          ...(resolvedAction === 'ncc_core' ? { guidance: '高级版通用底座：优先 ncc_search_node / ncc_open 免菜单直达节点，ncc_inspect 一次读完页面按钮/表格/弹窗；ncc_ajax 仅对严格白名单只读 .do 开放 mode:"read"，其余接口必须显式传 mode:"write"。只读操作可省略 requestId，单次调用内联等待终态，无需循环 run_get。' } : {}),
          ...(resolvedAction === 'ncc_opening' ? { guidance: '高级版期初零选择器回读：总账期初走 getInit.do，固资卡片走 querylist.do，AR/AP/期初付款单/期初收款单自动打开节点并支持分体表格与 React Fiber 直读。缺少金额或总条数时严格报错，不静默补 0 或误判 complete。' } : {}),
          ...(resolvedAction === 'ncc_master' ? { guidance: '高级版基础数据只读直查（免 OpenAPI 密钥）：复用浏览器登录态走已验证同源只读 .do 接口，支持客户、供应商、银行账户、部门、人员、会计科目、辅助核算项、自定义档案、收支项目与成本中心。返回 observationId 可直接用于 run_finish 验收。' } : {}),
          catalogAnswer: [`只查目录的调用：${example}。此调用只传 runId 和 action，不传 operation 或 args。`, ...parameters].join('\n'),
          next: '只查入口且已找到所需操作时，直接答复。示例引用目录调用；inputSchema 描述的是具体 operation 的参数。' +
            (resolvedAction === 'fields' ? '用户只问入口和必填项时引用 catalogAnswer 即可。不推断枚举的业务含义或参数值。' : '') };
      }
      return { edition, ...missingEdition, ...lookupResult, operations: entries,
        ...(!names.length ? { ...(availableActions.length ? { availableActions } : {}), next: availableActions.length ? 'product_tools' : (!edition ? 'run_begin' : 'script_find') } : {}) };
    }
    if (!names.includes(operation) || args?.runId !== undefined && args.runId !== runId) {
      throw Object.assign(new Error(!edition ? MISSING_EDITION_HINT : 'Operation outside the selected run, edition or action.'), { code: 'INVALID_ARGUMENT' });
    }
    const { schema, method } = operations.get(operation);
    const cleanedArgs = args && typeof args === 'object' ? { ...args } : {};
    if (cleanedArgs.operation === operation) delete cleanedArgs.operation;
    const parsed = schema.safeParse(schema.shape.runId ? { ...cleanedArgs, runId } : cleanedArgs);
    if (!parsed.success) throw Object.assign(new Error(parsed.error.message), { code: 'INVALID_ARGUMENT' });
    return method(parsed.data, run.scriptContext?.intent || run.goal);
  }
  return { read: readProductTools, add(name, description, shape, method, resultSchema) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
    if (toolset === 'all') register(name, description, shape, method, resultSchema);
  } };
}

module.exports = { productCatalog, catalogLookup, editionRoute, supportsYonbuilder, actionsForEdition };
