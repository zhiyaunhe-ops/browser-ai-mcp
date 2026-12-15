'use strict';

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
  const groups = service.yoncodeCleanup
    ? {
        ...defaultGroups,
        rule: [...defaultGroups.rule, 'yonbuilder_interaction_rule_get'],
        workbench: ['asp_workbench_open_node', 'asp_workbench_query_templates', 'asp_workbench_query_general_applications'],
        template: ['asp_ui_template_update_field', 'asp_ui_template_verify_batch'],
      } : { ...defaultGroups };
  if (service.clientContext?.role === 'dsh') delete groups.workflow;
  const operations = new Map();
  require('./config-sync').registerSync(operations, service, readProductTools);
  register('product_tools', '用于定向目录查询或调用已知高效原生操作。若任务是字段显隐、必填、只读等批量 UI 配置，已有持久化 JS/API 或匹配脚本时直接 browser_run；不要反复枚举目录或逐字段点按。未知字段主键/保存契约才定向查询 fields、designer、workbench 或 template。只查目录时传 {runId, action}，拿到所需操作和参数即可，不调用具体操作或 run_finish。查设计资料：传 {runId, action:"designer", operation:"yonbuilder_design_knowledge", args:{query:"组件与问题"}}。', {
    runId: z.string().min(1), action: z.enum(Object.keys(groups)).optional(),
    specialist: z.enum(Object.keys(specialties)).optional(),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }, readProductTools);
  async function readProductTools({ runId, action, specialist, operation, args }) {
    const run = service.run(runId);
    const edition = run.domain_tag;
    const supported = supportsYonbuilder(edition);
    const missingEdition = '当前 run 未确定产品版本。若已知版本，用新的 requestId 调用 run_begin，将产品类别传入顶层 domain_tag，再用新的 runId 查询。';
    if (!action && operation === undefined && args === undefined) {
      if (!supported) return { edition, operations: [], next: 'script_find', ...(!edition ? { message: missingEdition } : {}) };
      if (specialist) return { edition, ...specialistBrief(specialist, service.yoncodeCleanup) };
      return { edition, intent: run.scriptContext?.intent || run.goal,
        guidance: '按用户要达到的业务结果自行分工，不向用户展示分类或要求选智能体。复合需求按步骤组合；普通查询直接用基础操作。只在业务结果本身不明确时询问，例如超限是仅提示、禁止保存还是转主管审批。需要详细步骤时用 specialist 读取 MCP 内置指引。写入、导入、发布仍需对应授权。',
        specialties: Object.fromEntries(Object.entries(specialties).map(([key, entry]) => [key, entry.scope])),
        actions: Object.keys(groups) };
    }
    if (specialist || !action) throw Object.assign(new Error('Use specialist alone, or action for an operation.'), { code: 'INVALID_ARGUMENT' });
    const names = supported ? groups[action] : [];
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
          ...(action === 'config_sync' ? { guidance: 'snapshot reads template fields. Preview exact changes before apply. Use a unique requestId per batch. Never replay an uncertain write. UDFs use the profile-bound designer.' } : {}),
          ...(action === 'designer' ? { scope: '离线 operation 契约', pageActions: '未观察页面。此目录没有页面已注册的 ai.* 名称及参数；仅已打开且获授权的页面才能枚举。' } : {}),
          catalogAnswer: [`只查目录的调用：${example}。此调用只传 runId 和 action，不传 operation 或 args。`, ...parameters].join('\n'),
          next: '只查入口且已找到所需操作时，直接答复。示例引用目录调用；inputSchema 描述的是具体 operation 的参数。' +
            (action === 'fields' ? '用户只问入口和必填项时引用 catalogAnswer 即可。不推断枚举的业务含义或参数值。' : '') };
      }
      return { edition, ...lookupResult, operations: entries,
        ...(!names.length ? { next: 'script_find' } : {}), ...(!edition ? { message: missingEdition } : {}) };
    }
    if (!names.includes(operation) || args?.runId !== undefined && args.runId !== runId) {
      throw Object.assign(new Error(!edition ? missingEdition : 'Operation outside the selected run, edition or action.'), { code: 'INVALID_ARGUMENT' });
    }
    const { schema, method } = operations.get(operation);
    const parsed = schema.safeParse(schema.shape.runId ? { ...args, runId } : args ?? {});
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
  return { read: readProductTools, add, expose };
}

module.exports = { productCatalog, catalogLookup };
