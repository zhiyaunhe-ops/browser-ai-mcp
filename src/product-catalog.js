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
  ncc_core: ['ncc_search_node', 'ncc_open', 'ncc_ajax', 'ncc_inspect'],
  ncc_opening: ['ncc_gl_opening_totals', 'ncc_fa_cards_summary', 'ncc_arap_opening_summary']
};
const groups = { ...yonbuilderGroups, ...advancedGroups };
const yonbuilderEditions = new Set(['YonBuilder', DEFAULT_EDITION]);

const supportsYonbuilder = edition => yonbuilderEditions.has(productEdition(edition));

function effectiveEdition(domainTag) {
  if (typeof domainTag !== 'string' || !domainTag.trim()) {
    return { edition: DEFAULT_EDITION, defaulted: true };
  }
  return { edition: productEdition(domainTag), defaulted: false };
}

function actionsForEdition(edition) {
  if (isAdvancedEdition(edition)) return Object.keys(advancedGroups);
  if (supportsYonbuilder(edition)) return Object.keys(yonbuilderGroups);
  return [];
}

function editionRoute(run) {
  const { edition, defaulted } = effectiveEdition(run?.domain_tag);
  const productToolActions = actionsForEdition(edition);
  if (isAdvancedEdition(edition)) {
    return {
      edition,
      productToolActions,
      operations: { ...advancedGroups },
      guide: 'ncc-fastpath.md',
      next: '已锁定高级版（NC Cloud）：优先调用 product_tools(action:"ncc_core"|"ncc_opening") 免菜单直达节点、直调同源加密 .do 接口、结构化读页与零选择器期初回读；写接口须在 ncc_ajax 传 mode:"write"。'
    };
  }
  if (supportsYonbuilder(edition)) {
    return {
      edition,
      ...(defaulted ? { defaulted: true } : {}),
      productToolActions,
      next: defaulted
        ? '未显式传入 domain_tag，product_tools 默认按主力版本「超级版和旗舰版」路由；其他版本请在 run_begin 开头显式传入 domain_tag。'
        : '按业务动作调用 product_tools(action:"config_sync"|"fields"|...) 或匹配 script_find 流程。'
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
    const action = /期初|应付|应收|总账|固定资产/.test(intent) ? 'ncc_opening' : 'ncc_core';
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
  register('product_tools', '按当前 run 的 domain_tag 路由本版本专属快车道操作（仅注入当前选定版本的工具与契约）。首次可仅传 runId 浏览可用 action，或传 runId+action 获取参数契约，再带 operation 和 args 调用。', {
    runId: z.string().min(1),
    action: z.string().min(1).optional().describe('当前版本可用的 action 分组，见 run_begin.editionRoute 或 product_tools({runId})。'),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }, readProductTools);
  async function readProductTools({ runId, action, operation, args }) {
    const run = service.run(runId);
    const { edition, defaulted } = effectiveEdition(run.domain_tag);
    const availableActions = actionsForEdition(edition);
    const editionNotice = defaulted
      ? { defaultedEdition: true, editionHint: '当前 run 未显式传 domain_tag，已按默认主力版本「超级版和旗舰版」路由；其他版本请在 run_begin 开头显式传 domain_tag。' }
      : {};
    if (!action && operation === undefined && args === undefined) {
      return {
        edition: run.domain_tag ?? edition,
        ...editionNotice,
        actions: availableActions,
        next: availableActions.length
          ? `调用 product_tools({runId:${JSON.stringify(runId)},action:${JSON.stringify(availableActions[0])}}) 查看参数契约。`
          : 'script_find'
      };
    }
    if (!action || !Object.hasOwn(groups, action)) {
      throw Object.assign(new Error(`Unknown or missing action${availableActions.length ? '; available for this edition: ' + availableActions.join(', ') : ''}.`), { code: 'INVALID_ARGUMENT' });
    }
    const names = availableActions.includes(action) ? groups[action] : [];
    if (operation === undefined && args === undefined) {
      const entries = names.map(name => {
        const { description, schema } = operations.get(name);
        return { operation: name, description, inputSchema: zodToJsonSchema(schema) };
      });
      let lookupResult = {};
      if (entries.length) {
        const example = `product_tools(${JSON.stringify({ runId, action })})`;
        const parameters = entries.map(({ operation, inputSchema }) =>
          `${operation}：${inputSchema.required?.length ? '必填 ' + inputSchema.required.join('、') : '无固定必填项'}`);
        lookupResult = { example,
          ...(action === 'designer' ? { scope: '离线 operation 契约', pageActions: '未观察页面。此目录没有页面已注册的 ai.* 名称及参数；仅已打开且获授权的页面才能枚举。' } : {}),
          ...(action === 'ncc_core' ? { guidance: '高级版通用底座：优先 ncc_search_node / ncc_open 免菜单直达节点，ncc_ajax 走同源加密 .do 接口，ncc_inspect 一次读完页面按钮/表格/弹窗。单次调用内联等待终态，无需循环 run_get。' } : {}),
          ...(action === 'ncc_opening' ? { guidance: '高级版期初零选择器回读：总账期初走 getInit.do，固资卡片走 querylist.do，AR/AP/期初付款单自动打开节点并解析表头、总条数与合计行。返回的 observationId 可直接用于 run_finish 验收。' } : {}),
          catalogAnswer: [`只查目录的调用：${example}。此调用只传 runId 和 action，不传 operation 或 args。`, ...parameters].join('\n'),
          next: '只查入口且已找到所需操作时，直接答复。示例引用目录调用；inputSchema 描述的是具体 operation 的参数。' +
            (action === 'fields' ? '用户只问入口和必填项时引用 catalogAnswer 即可。不推断枚举的业务含义或参数值。' : '') };
      }
      return { edition: run.domain_tag ?? edition, ...editionNotice, ...lookupResult, operations: entries,
        ...(!names.length ? { ...(availableActions.length ? { availableActions } : {}), next: availableActions.length ? 'product_tools' : 'script_find' } : {}) };
    }
    if (!names.includes(operation) || args?.runId !== undefined && args.runId !== runId) {
      throw Object.assign(new Error('Operation outside the selected run, edition or action.'), { code: 'INVALID_ARGUMENT' });
    }
    const { schema, method } = operations.get(operation);
    const parsed = schema.safeParse(schema.shape.runId ? { ...args, runId } : args ?? {});
    if (!parsed.success) throw Object.assign(new Error(parsed.error.message), { code: 'INVALID_ARGUMENT' });
    return method(parsed.data, run.scriptContext?.intent || run.goal);
  }
  return { read: readProductTools, add(name, description, shape, method, resultSchema) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
    if (toolset === 'all') register(name, description, shape, method, resultSchema);
  } };
}

module.exports = { productCatalog, catalogLookup, editionRoute, supportsYonbuilder, actionsForEdition };
