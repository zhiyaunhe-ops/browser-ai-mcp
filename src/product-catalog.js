'use strict';

const { productEdition } = require('./product-edition');

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');

const groups = {
  metadata: ['yonbuilder_app_list', 'yonbuilder_app_get', 'yonbuilder_bizobj_list', 'yonbuilder_page_list'],
  designer: ['yonbuilder_design_knowledge'],
  fields: ['yonbuilder_field_get', 'yonbuilder_field_preview', 'yonbuilder_field_set'],
  page: ['yonbuilder_open', 'yonbuilder_current_page'],
  rule: ['yonbuilder_interaction_rule'],
  cli: ['yonbuilder_cli']
};
const yonbuilderEditions = new Set(['YonBuilder', '超级版和旗舰版']);

function productCatalog(register, service, toolset) {
  const operations = new Map();
  register('product_tools', '按当前 run 的产品版本和业务动作查询操作。首次只传 runId、action 获取参数，再带 operation 和 args 调用。业务流程用 script_find 按意图匹配。', {
    runId: z.string().min(1), action: z.enum(Object.keys(groups)),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }, async ({ runId, action, operation, args }) => {
    const run = service.run(runId);
    const edition = run.domain_tag;
    const names = yonbuilderEditions.has(productEdition(edition)) ? groups[action] : [];
    if (operation === undefined && args === undefined) {
      return { edition, operations: names.map(name => {
        const { description, schema } = operations.get(name);
        return { operation: name, description, inputSchema: zodToJsonSchema(schema) };
      }), ...(!names.length ? { next: 'script_find' } : {}) };
    }
    if (!names.includes(operation) || args?.runId !== undefined && args.runId !== runId) {
      throw Object.assign(new Error('Operation outside the selected run, edition or action.'), { code: 'INVALID_ARGUMENT' });
    }
    const { schema, method } = operations.get(operation);
    const parsed = schema.safeParse(schema.shape.runId ? { ...args, runId } : args ?? {});
    if (!parsed.success) throw Object.assign(new Error(parsed.error.message), { code: 'INVALID_ARGUMENT' });
    return method(parsed.data, run.scriptContext?.intent || run.goal);
  });
  return { add(name, description, shape, method, resultSchema) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
    if (toolset === 'all') register(name, description, shape, method, resultSchema);
  } };
}

module.exports = { productCatalog };
