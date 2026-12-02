'use strict';

const { supportsYonbuilder } = require('./yonbuilder-specialties');
const { specialties, specialistBrief } = require('./business-routing');

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');

const groups = {
  metadata: ['yonbuilder_app_list', 'yonbuilder_app_get', 'yonbuilder_bizobj_list', 'yonbuilder_page_list'],
  fields: ['yonbuilder_field_get', 'yonbuilder_field_preview', 'yonbuilder_field_set'],
  page: ['yonbuilder_open', 'yonbuilder_current_page'],
  designer: ['yonbuilder_designer_action', 'yonbuilder_design_knowledge'],
  rule: ['yonbuilder_interaction_rule'],
  workflow: ['yonbuilder_workflow'],
  cli: ['yonbuilder_cli']
};

function productCatalog(register, service, toolset) {
  const operations = new Map();
  register('product_tools', '先用 run_begin 取得 runId。加 action 列入口及参数；只查目录时到此为止，不传 operation 或 args。加 specialist 读专项说明。查设计资料：{runId, action:"designer", operation:"yonbuilder_design_knowledge", args:{query:"组件与问题"}}。业务流程用 script_find。', {
    runId: z.string().min(1), action: z.enum(Object.keys(groups)).optional(),
    specialist: z.enum(Object.keys(specialties)).optional(),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }, async ({ runId, action, specialist, operation, args }) => {
    const run = service.run(runId);
    const edition = run.domain_tag;
    const supported = supportsYonbuilder(edition);
    const missingEdition = '当前 run 未确定产品版本。若已知版本，用新的 requestId 调用 run_begin，将产品类别传入顶层 domain_tag，再用新的 runId 查询。';
    if (!action && operation === undefined && args === undefined) {
      if (!supported) return { edition, operations: [], next: 'script_find', ...(!edition ? { message: missingEdition } : {}) };
      if (specialist) return { edition, ...specialistBrief(specialist) };
      return { edition, intent: run.scriptContext?.intent || run.goal,
        guidance: '按用户要达到的业务结果自行分工，不向用户展示分类或要求选智能体。复合需求按步骤组合；普通查询直接用基础操作。只在业务结果本身不明确时询问，例如超限是仅提示、禁止保存还是转主管审批。需要详细步骤时用 specialist 读取 MCP 内置指引。写入、导入、发布仍需对应授权。',
        specialties: Object.fromEntries(Object.entries(specialties).map(([key, entry]) => [key, entry.scope])),
        actions: Object.keys(groups) };
    }
    if (specialist || !action) throw Object.assign(new Error('Use specialist alone, or action for an operation.'), { code: 'INVALID_ARGUMENT' });
    const names = supported ? groups[action] : [];
    if (operation === undefined && args === undefined) {
      return { edition, operations: names.map(name => {
        const { description, schema } = operations.get(name);
        return { operation: name, description, inputSchema: zodToJsonSchema(schema) };
      }), ...(!names.length ? { next: 'script_find' } : {}), ...(!edition ? { message: missingEdition } : {}) };
    }
    if (!names.includes(operation) || args?.runId !== undefined && args.runId !== runId) {
      throw Object.assign(new Error(!edition ? missingEdition : 'Operation outside the selected run, edition or action.'), { code: 'INVALID_ARGUMENT' });
    }
    const { schema, method } = operations.get(operation);
    const parsed = schema.safeParse(schema.shape.runId ? { ...args, runId } : args ?? {});
    if (!parsed.success) throw Object.assign(new Error(parsed.error.message), { code: 'INVALID_ARGUMENT' });
    return method(parsed.data, run.scriptContext?.intent || run.goal);
  });
  function add(name, description, shape, method, resultSchema) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
    if (toolset === 'all') register(name, description, shape, method, resultSchema);
  }
  function expose(name, description, shape, method, resultSchema) {
    add(name, description, shape, method, resultSchema);
    if (toolset !== 'all') register(name, description, shape, method, resultSchema);
  }
  return { add, expose };
}

module.exports = { productCatalog };
