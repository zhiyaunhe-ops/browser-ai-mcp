'use strict';

const { isAdvancedEdition } = require('./product-edition');
const { z } = require('zod');
const { specialties, specialistBrief } = require('./business-routing');
const { apiIntent } = require('./flagship-read');

const release = require('./openapi-release');

const defaultGroups = {
  api_release: [release.operation],
  flagship_openapi: ['flagship_api_query', 'flagship_api_batch', 'flagship_api_catalog', 'flagship_api_describe',
    'flagship_api_sync', 'flagship_api_index', 'flagship_api_execute'],
  config_sync: ['snapshot', 'preview', 'apply'],
  metadata: ['yonbuilder_app_list', 'yonbuilder_app_get', 'yonbuilder_bizobj_list', 'yonbuilder_page_list'],
  fields: ['yonbuilder_field_get', 'yonbuilder_field_preview', 'yonbuilder_field_set'],
  page: ['yonbuilder_open', 'yonbuilder_current_page'],
  designer: ['yonbuilder_designer_action', 'yonbuilder_design_knowledge'],
  rule: ['yonbuilder_interaction_rule', 'yonbuilder_interaction_rule_get'],
  workbench: ['asp_workbench_open_node', 'asp_workbench_query_templates', 'asp_workbench_query_general_applications'],
  template: ['asp_ui_template_update_field', 'asp_ui_template_verify_batch'],
  workflow: ['yonbuilder_workflow', 'workflow_bill_predict'],
  cli: ['yonbuilder_cli', 'flagship_formula_query']
};

const guidance = {
  api_release: release.guidance,
  flagship_openapi: 'Use a dedicated verified role run. Sync once per identity; catalog lists grants, describe reads live definitions. Describe the best matches together; full indexing is optional. For one known record, query with select and formulaFallback to read absent fields only. Use query for reads, execute with requestId for authorized mutations. Check unclassified contracts before executing.',
  config_sync: 'snapshot reads template fields. Preview exact changes before apply. Use a unique requestId per batch. Never replay an uncertain write. UDFs use the profile-bound designer.',
};

function actionFor(intent) {
  if (release.matches(intent)) return 'api_release';
  if (/openapi|开放平台|开放接口/i.test(intent)) return 'flagship_openapi';
  if (/公式(?:补查|取数|查数|查字段)|getValue\b/i.test(intent)) return 'cli';
  if (/交互规则/.test(intent)) return 'rule';
  if (/模板/.test(intent) && /批量(?:回读|核验|核对|校验|验证)|逐字段回读/.test(intent)) return 'template';
  if (/配置快照|批量配置/.test(intent)) return 'config_sync';
  if (specialties.workflow.match.test(intent)) return 'workflow';
  if (/业务对象列表|应用列表|页面列表/.test(intent)) return 'metadata';
  if (/(?:字段.{0,16}(?:必填|预演|修改|读取)|(?:读取|查看|预演|修改).{0,6}字段)/.test(intent)) return 'fields';
  if (/通用申请单|工作台节点|模板列表|查询企业级模板/.test(intent)) return 'workbench';
  if (/设计器|原生动作/.test(intent)) return 'designer';
  if (apiIntent(intent) || (/(?:列表|详情|明细|状态)$/.test(intent) && apiIntent('查询' + intent))) return 'flagship_openapi';
}

function create(register, service, toolset, readProductTools) {
  const groups = { ...defaultGroups };
  if (service?.clientContext?.role === 'dsh') delete groups.workflow;
  const operations = new Map();
  release.register(operations, service, 'flagship');
  const formula = require('./yonbuilder').registerFormula(operations, service);
  require('./flagship-openapi').register(operations, service, formula);
  require('./config-sync').registerSync(operations, service, readProductTools);

  function overview(run, specialist) {
    const edition = run.domain_tag;
    if (specialist) return { edition, ...specialistBrief(specialist, service.yoncodeCleanup) };
    return { edition, intent: run.scriptContext?.intent || run.goal,
      guidance: '按用户要达到的业务结果自行分工，不向用户展示分类或要求选智能体。复合需求按步骤组合；普通查询直接用基础操作。只在业务结果本身不明确时询问，例如超限是仅提示、禁止保存还是转主管审批。需要详细步骤时用 specialist 读取 MCP 内置指引。写入、导入、发布仍需对应授权。',
      specialties: Object.fromEntries(Object.entries(specialties).map(([key, entry]) => [key, entry.scope])),
      actions: Object.keys(groups) };
  }

  // Legacy direct tools must obey the same edition boundary as product_tools.
  function exposeDirect(name, description, shape, method, resultSchema) {
    register(name, description, shape, (args, extra) => {
      // Inspect an existing run only; the direct method still validates its
      // own arguments before reporting a missing run.
      const run = args.runId && service.store.get('run', args.runId);
      if (isAdvancedEdition(args.domain_tag) || isAdvancedEdition(run?.domain_tag)) {
        throw Object.assign(new Error('Operation outside the selected edition.'), { code: 'INVALID_ARGUMENT' });
      }
      return method(args, extra);
    }, resultSchema);
  }

  function add(name, description, shape, method, resultSchema) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
    if (toolset === 'all') exposeDirect(name, description, shape, method, resultSchema);
  }
  function expose(name, description, shape, method, resultSchema) {
    add(name, description, shape, method, resultSchema);
    if (toolset !== 'all') exposeDirect(name, description, shape, method, resultSchema);
  }
  return { groups, operations, guidance, overview, add, expose };
}

module.exports = { defaultGroups, actionFor, create };
