'use strict';

const { productEdition } = require('./product-edition');

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');

const groups = {
  config_sync: ['snapshot', 'preview', 'apply'],
  metadata: ['yonbuilder_app_list', 'yonbuilder_app_get', 'yonbuilder_bizobj_list', 'yonbuilder_page_list'],
  designer: ['yonbuilder_designer_action', 'yonbuilder_design_knowledge'],
  fields: ['yonbuilder_field_get', 'yonbuilder_field_preview', 'yonbuilder_field_set'],
  page: ['yonbuilder_open', 'yonbuilder_current_page'],
  rule: ['yonbuilder_interaction_rule'],
  cli: ['yonbuilder_cli']
};
const yonbuilderEditions = new Set(['YonBuilder', '超级版和旗舰版']);

const supportsYonbuilder = edition => yonbuilderEditions.has(productEdition(edition));

function catalogLookup(run) {
  const intent = run.scriptContext?.intent || run.goal;
  if (run.criteria.length || !supportsYonbuilder(run.domain_tag)) return;
  const onlyLookup = /(?:只|仅).{0,12}(?:查|列|看|发现).{0,48}(?:入口|目录|操作|参数)/.test(intent);
  const listRequest = /^(?:列出|列举)[^。；]*(?:入口|目录|入口名称|所需参数)[。？]?$/.test(intent);
  if (!onlyLookup && !listRequest) return;
  let action;
  if (/(?:字段.{0,16}(?:必填|预演|修改|读取)|(?:读取|查看|预演|修改).{0,6}字段)/.test(intent)) action = 'fields';
  else if (/设计器|原生动作/.test(intent)) action = 'designer';
  if (action) return { tool: 'product_tools', arguments: { runId: run.runId, action } };
}

function productCatalog(register, service, toolset) {
  const operations = new Map();
  require('./config-sync').registerSync(operations, service, readProductTools);
  register('product_tools', '按当前 run 的产品版本和业务动作查询操作。首次只传 runId、action 获取参数，再带 operation 和 args 调用。业务流程用 script_find 按意图匹配。', {
    runId: z.string().min(1), action: z.enum(Object.keys(groups)),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }, readProductTools);
  async function readProductTools({ runId, action, operation, args }) {
    const run = service.run(runId);
    const edition = run.domain_tag;
    const names = supportsYonbuilder(edition) ? groups[action] : [];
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
          catalogAnswer: [`只查目录的调用：${example}。此调用只传 runId 和 action，不传 operation 或 args。`, ...parameters].join('\n'),
          next: '只查入口且已找到所需操作时，直接答复。示例引用目录调用；inputSchema 描述的是具体 operation 的参数。' +
            (action === 'fields' ? '用户只问入口和必填项时引用 catalogAnswer 即可。不推断枚举的业务含义或参数值。' : '') };
      }
      return { edition, ...lookupResult, operations: entries,
        ...(!names.length ? { next: 'script_find' } : {}) };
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

module.exports = { productCatalog, catalogLookup, supportsYonbuilder };
