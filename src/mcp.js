#!/usr/bin/env node
'use strict';

// Share only the installed stdio profiles. Explicit data directories, the
// combined development toolset and non-Windows installations remain standalone.
const residentRole = require.main === module && process.platform === 'win32' &&
  require('./yoncode-resident').residentRoles.get(process.argv.slice(2).join(' '));
if (residentRole) {
  require('./yoncode-resident').bridge(residentRole).catch(error => {
    console.error('Browser AI resident connection failed:', error.message);
    process.exitCode = 1;
  });
  return;
}

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { randomUUID } = require('node:crypto');
const { withClient, clientEnv } = require('./client-context');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { partialHandoff } = require('./partial-handoff');
const { createService, fingerprint } = require('./service');
const { registerEvaluationTools, reviewMemorySchema, sessionSource } = require('./review');
const { link: improvementLink } = require('./review/improvements');
const { updateTemplateField } = require('./asp-template');
const { verifyTemplateBatch } = require('./asp-template-batch');
const { workbenchScript, billQueryScript } = require('./asp-scripts');
const { supportsYonbuilder } = require('./yonbuilder-specialties');
const { productCatalog, catalogLookup, editionRoute } = require('./product-catalog');
const { readFields, inlineLookup, readNext } = require('./flagship-plan');
const { designKnowledge } = require('./design-knowledge');
const { designerAction } = require('./designer-action');
const { registerYonbuilder, registerYonbuilderWorkflow } = require('./yonbuilder');
const { interactionRule } = require('./interaction-rule');
const { readEmployeeRoute } = require('./employee-route');
const { employeeRouteRole, boundRunTarget } = require('./cli-login-env');
const { isAdvancedEdition, requestedEdition } = require('./product-edition');
const { resolveDomainTag } = require('./review/review-toolkit');
const { browserBinding } = require('./uat-browser-session');
const packageInfo = require('../package.json');

const text = z.string().min(1);
const domainTag = text.optional().describe('Product edition for reusable knowledge. Use the same exact domain_tag across environments.');
const idempotent = {
  runId: text.describe('Existing run identifier returned by run_begin.'),
  requestId: text.describe('Caller-selected key for this round. Use a new value for each new round; reuse it only for a retry of that same request.')
};
const pagination = { cursor: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(500).optional() };
const browserContext = z.object({
  pageLabel: text.optional().describe('业务流程页面名，仅用于匹配缓存流程；不是 Ego 页标签。'),
  intent: text.max(500).optional(), url: z.string().url().optional(), node: z.string().optional(), productVersion: z.string().optional()
});
const criterion = z.object({ id: text, path: z.string(), equals: z.unknown() })
  .describe('验收目标示例：{"id":"rows","path":"total","equals":3}。预期值的键用 equals。');
const webTarget = { selector: text.trim().min(1), timeoutMs: z.number().int().min(1).max(120000).optional() };
const webBatch = z.object({
  frames: z.array(text.trim().min(1)).max(8).optional().describe('外到内的同源 iframe CSS 路径；顶层省略。'),
  steps: z.array(z.discriminatedUnion('do', [
    z.object({ do: z.literal('click'), ...webTarget, text: text.trim().min(1).optional() }).strict(),
    z.object({ do: z.literal('fill'), ...webTarget, value: z.string() }).strict(),
    z.object({ do: z.literal('waitFor'), ...webTarget, value: z.string().optional(), hidden: z.boolean().optional() }).strict()
  ])).min(1).max(50)
}).strict();
const formula = z.union([text, z.object({ expression: text, display: z.string().optional() }).strict(), z.null()]);
const profileIdField = text.optional().describe('Ego Lite Profile ID（使用当前 Ego 实例 profiles() 返回的 id，不是显示名）。仅在首次创建 Ego 空间时生效。');
const workbenchRound = { ...idempotent, pageLabel: text.optional(), profileId: profileIdField, domain_tag: domainTag };
const batchTarget = z.object({
  templateId: text, templateName: text.optional(),
  designerUrl: z.string().url().describe('从目标模板工作台或保存步骤取得的 PC 设计器地址。'),
  field: text, fieldScope: z.enum(['header', 'detail']).optional(), detailEntity: text.optional(),
  fieldId: text.optional(), fieldNid: text.optional(),
  expected: z.record(z.unknown()).refine(value => Object.keys(value).length > 0,
    'Provide at least one expected property.').describe('按实际属性编码填写期望值，例如 {"bShowIt":false}。')
}).strict();

function readWorkbench(service, businessTool, method, { runId, requestId, pageLabel, profileId, domain_tag, ...input }, script = workbenchScript) {
  const code = 'const workflow = await import(' + JSON.stringify(script) + '); return await workflow.' + method + '(task, page, input);';
  return service.browserRun({ runId, requestId, pageLabel, profileId, domain_tag, businessTool, args: input, purpose: 'observe', timeoutMs: 120000, code });
}

function isQuery(toolset) {
  return toolset === 'query' || toolset === 'query-direct';
}

function createMcpServer(service, toolset = 'execution', employeeRouteSnapshot = clientEnv().BROWSER_AI_ASP_MENU_SNAPSHOT) {
  if (service === undefined && !isQuery(toolset)) service = createService();
  const yoncode = service?.yoncodeCleanup;
  const instructions = {
    all: yoncode ? 'Browser AI provides YonBuilder queries, durable browser runs and evidence review.' :
      'Browser AI provides YonBuilder queries, ASP workbench operations, durable browser runs and evidence review.',
    execution: '只查工具用 product_query({goal:"业务词"})。查授权路径或定义、查数用 run_begin，旗舰版传 browserRole 后可用 apiLookup 查路径与定义，apiRead 取数。业务任务先 run_begin，已配置站点时只需 {goal}，默认旗舰版。提供了网址就传原 url；指定高级版用 domain_tag:"高级版"。按本次 editionRoute、catalogLookup 和回执选用工具，不猜地址和参数。只查入口或查数省略 criteria。设计器工具查 product_tools，不探测宿主 Copilot。复核已有 run 用 run_get；执行中传原 executionId、view:"status"、waitMs:4000，不重放。保存后独立回读并验收目标界面。',
    query: '用友操作目录和本地设计资料。',
    'query-direct': '用友操作目录和本地设计资料。',
    review: 'Review browser run evidence, submit assessments and track improvements.'
  };
  if (!Object.hasOwn(instructions, toolset)) throw new Error('Expected --tools ' + Object.keys(instructions).join(', '));
  const name = toolset === 'review' ? 'browser-ai-review' : 'browser-ai';
  const server = new McpServer({ name, version: packageInfo.version }, {
    instructions: instructions[toolset] + (yoncode && toolset === 'all' ? ' For authorized YonBuilder field visibility, required/read-only, and similar UI configuration, prefer browser_run with a known persistent JS/API path or matched script; use product_tools for targeted discovery or an efficient native operation. Batch exact targets and independently verify saved configuration and employee UI; DOM-only changes do not count.' : '') + ' Tool results are returned in structuredContent.data.'
  });
  const register = (name, description, inputSchema, method, resultSchema) => server.registerTool(name, {
    description, inputSchema, outputSchema: { data: resultSchema
      ? z.union([resultSchema, z.object({ code: text, message: z.string() }).passthrough()]) : z.unknown() }
  }, async (args, extra) => {
    if (service?.sharedSession) service.activeCalls++;
    try {
      const data = await withClient(service?.clientContext, () => method(args, extra));
      const structuredContent = { data };
      return { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
    } catch (error) {
      const data = { code: error.code || 'INTERNAL_ERROR', message: error.message,
        ...(error.cli ? { cli: error.cli } : {}),
        ...(error.currentRevision === undefined ? {} : { currentRevision: error.currentRevision }),
        ...(error.runId === undefined ? {} : { runId: error.runId }),
        ...(error.existingRequest === undefined ? {} : { existingRequest: error.existingRequest }),
        ...(error.blockingExecutions === undefined ? {} : { blockingExecutions: error.blockingExecutions }),
        ...(error.readbacks === undefined ? {} : { readbacks: error.readbacks }),
        ...(error.executionStarted === undefined ? {} : { executionStarted: error.executionStarted }),
        ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}),
        ...(Array.isArray(error.issues) ? { issues: error.issues } : {}) };
      return { isError: true, structuredContent: { data }, content: [{ type: 'text', text: JSON.stringify({ data }) }] };
    } finally {
      if (service?.sharedSession && --service.activeCalls === 0 && service.clientGone) service.onIdleDisconnect();
    }
  });
  if (!isQuery(toolset)) {
    register('evidence_query', 'Read paginated run or execution records. view=api returns observed request methods, paths, parameter shapes, statuses and capture gaps.', {
      runId: text, view: z.enum(['records', 'trace', 'api']).default('records'), ...pagination, executionId: text.optional()
    }, args => service.queryEvidence(args));
    if (toolset === 'review' || toolset === 'all') registerEvaluationTools(register, service);
    if (toolset === 'review') return server;
  }
  const catalog = productCatalog(register, service, toolset);
  const catalogOnly = isQuery(toolset) || yoncode || ['standalone', 'dsh'].includes(service.clientContext?.role);
  const registerProduct = catalogOnly ? catalog.add : catalog.expose;
  const registerKnowledge = isQuery(toolset) ? catalog.expose : registerProduct;
  registerKnowledge('yonbuilder_design_knowledge', '按组件和问题检索本地设计资料。命中属性已回答问题就引用版本和文档 ID。defaultSource:"none" 表示资料未给静态默认值，不能据此判断未配置时的运行时行为。', {
    query: z.string().trim().min(1).optional(), id: text.optional(), property: text.optional(),
    offset: z.number().int().nonnegative().optional()
  }, async args => {
    const result = await designKnowledge(args);
    const hit = result.matches?.[0];
    const property = hit?.property ?? result.property;
    return { ...result,
      ...(property?.defaultSource === 'none' ? { defaultEvidence: {
        documentId: hit?.id ?? result.id, property: property.name, staticDefault: '本条资料没有静态默认值',
        whenOmitted: '未记载。给出的启用值只说明设置该值时的效果；不能得出“不配置就关闭”或“必须显式设置才生效”。'
      } } : {}),
      ...(hit?.property && hit.sourceFile ? {
        next: '命中属性可直接引用：版本见 version，文档见该项 id。若已覆盖所问，答复即结束。'
      } : {}) };
  });
  const bound = registerYonbuilder(registerProduct, service);
  registerYonbuilderWorkflow(catalog.add, service, bound);
  catalog.add('yonbuilder_designer_action', '查询页面已注册的 ai.* 动作及参数：外层 runId，args 传新的唯一 requestId，省略内层 action。pageLabel 可选；执行动作才传 action，payload 默认为 {}。此 operation 即便只枚举也会运行浏览器轮次，需要已打开且获授权的设计器。只查入口时给目录示例即可。', {
    ...idempotent, pageLabel: text.optional(), action: z.string().regex(/^ai\.[A-Za-z0-9_.]+$/).optional(),
    payload: z.record(z.unknown()).default({})
  }, ({ action, payload, ...round }) => service.browserRun({
    ...round, purpose: !action || action === 'ai.page.info' ? 'observe' : 'execute', args: { action, payload },
    code: `return await page.evaluate(${designerAction.toString()}, input);`
  }));

  registerProduct('asp_workbench_open_node', '按工作台服务名打开旗舰版/超级版工作台节点；同名节点可指定 nodeCode。返回执行 ID，通过 run_get 读取结果。', {
    ...workbenchRound, nodeName: text.describe('工作台中的精确服务名称，例如 UI模板。'),
    nodeCode: text.optional().describe('同名目录节点可用候选中的服务编码区分。')
  }, args => readWorkbench(service, 'asp_workbench_open_node', 'openNode', args));
  registerProduct('asp_workbench_query_templates', '按单据和 PC 页面类型查询企业级模板。支持模板 ID、名称和交易类型筛选，通过 run_get 读取候选。', {
    ...workbenchRound, documentName: text.optional(), documentPath: z.array(text).nonempty().optional(),
    pageType: text.optional(), templateId: text.optional(), templateName: text.optional(), transactionType: text.optional(),
    limit: z.number().int().min(1).max(50).optional().describe('最多返回多少条模板定位信息，默认 10 条。')
  }, args => readWorkbench(service, 'asp_workbench_query_templates', 'queryTemplates', args));
  registerProduct('asp_workbench_query_general_applications', '按完整单号查询旗舰版/超级版通用申请单。通过 run_get 读取匹配结果和查询完整性。', {
    ...workbenchRound, billCode: text.describe('通用申请单的完整单据编号。')
  }, args => readWorkbench(service, 'asp_workbench_query_general_applications', 'queryGeneralApplications', args, billQueryScript));
  registerProduct('asp_ui_template_update_field', '读写旗舰版/超级版 PC 模板字段。changes={} 读取，changes.properties 设置属性，changes.formula 设置公式。返回候选或保存后的回读结果。配置修改使用配置身份对应的实际 profileId。', {
    runId: text.optional(), requestId: text, domain_tag: domainTag, profileId: profileIdField, templateId: text.optional(), templateName: text.optional(), transactionType: text.optional(),
    documentName: text.optional().describe('工作台 UI 模板树中的单据名称。默认通用报销单。'),
    documentPath: z.array(text).nonempty().optional().describe('从业务域到单据名称的完整目录路径，用于区分同名单据。'),
    pageType: text.optional().describe('工作台选定单据下的 PC 页面类型名称。省略时使用该单据的默认页面。'),
    designerUrl: z.string().url().optional(), field: text,
    fieldScope: z.enum(['header', 'detail']).optional().describe('header 表头，detail 明细列。默认表头。'),
    detailEntity: text.optional().describe('候选明细表的实体编码，提供后按明细定位。'),
    fieldId: text.optional().describe('候选中的持久字段 ID，优先用于区分同一实体内的同名字段。'),
    fieldNid: text.optional().describe('设计器节点 ID。缺少持久字段 ID 时，可用稳定的节点 ID 区分同名字段。'),
    changes: z.object({
      required: z.boolean().optional(), visible: z.boolean().optional(), editable: z.boolean().optional(),
      caption: text.optional(), formula: formula.optional().describe('计算公式表达式或带 display 的对象。null 清空公式。'),
      properties: z.record(z.unknown()).optional().describe('键为该字段的属性编码或面板上的精确名称，值按设计器元数据填写。下拉选项使用其 value。')
    }).strict()
  }, args => updateTemplateField(service, args));
  registerProduct('asp_ui_template_verify_batch', '在原 run 中按 targets 逐字段回读已保存的模板，返回期望值、实际值和验收观察引用。支持 verifiedTargets 和 allSelectedFieldsMatch 条件。', {
    ...idempotent, targets: z.array(batchTarget).nonempty()
  }, args => verifyTemplateBatch(service, args));
  catalog.add('yonbuilder_interaction_rule_get', 'Read one saved interaction rule by exact template, bill, domain and code on the current designer origin.', {
    ...idempotent, pageLabel: text.optional(), templateId: z.string().regex(/^\d+$/), billNo: text, ownDomain: text, ruleCode: text
  }, ({ templateId, billNo, ownDomain, ruleCode, ...round }) => service.browserRun({
    ...round, purpose: 'observe', args: { templateId, billNo, ownDomain, ruleCode },
    code: `return await page.evaluate(async ({ templateId, billNo, ownDomain, ruleCode }) => {
      if (!location.pathname.startsWith('/iuap-yonbuilder-designer/')) throw new Error('Expected designer page');
      const params = new URLSearchParams({ templateId, billNo, ownDomain, caseType: '', pageSize: '1000', pageNumber: '0' });
      const response = await fetch('/iuap-yonbuilder-designer/iuap-front/hpabillstaterule/new/listRules?' + params, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok || Number(body.code) !== 200 || !Array.isArray(body.data?.rules)) throw new Error('Interaction rule query failed');
      if (body.data.count > body.data.rules.length) throw new Error('Incomplete interaction rule list');
      const matches = body.data.rules.filter(rule => rule.code === ruleCode && String(rule.templateId) === templateId && rule.billNo === billNo);
      if (matches.length !== 1) throw new Error('Expected one matching rule, got ' + matches.length);
      return matches[0];
    }, input);`
  }));
  registerProduct('yonbuilder_interaction_rule', 'Read a rule, capture one successful unchanged save in page memory, rename with readback, or release the capture. Use the same designer document for all rounds.', {
    ...idempotent, pageLabel: text.optional(), operation: z.enum(['read', 'capture', 'rename', 'release']),
    templateId: text, billNo: text, ownDomain: text, ruleCode: text,
    expectedName: text.optional().describe('Current rule name, required for capture and rename.'),
    name: text.optional().describe('New rule name, required for rename.')
  }, ({ runId, requestId, pageLabel, ...input }) => {
    if (['capture', 'rename'].includes(input.operation) && !input.expectedName) {
      throw Object.assign(new Error('expectedName is required for capture and rename.'), { code: 'INVALID_ARGUMENT' });
    }
    if (input.operation === 'rename' && !input.name?.trim()) {
      throw Object.assign(new Error('name is required for rename.'), { code: 'INVALID_ARGUMENT' });
    }
    return service.browserRun({
      runId, requestId, pageLabel, purpose: input.operation === 'read' ? 'observe' : 'execute', args: input,
      code: `return await page.evaluate(${interactionRule.toString()}, input);`
    });
  });
  if (isQuery(toolset)) return server;

  function boundTarget(args) {
    const binding = JSON.parse(clientEnv().BROWSER_AI_CLI_LOGIN_BINDING || '{}');
    const target = args.domain_tag ?? args.reviewMemory?.domain_tag ?? requestedEdition(args.goal);
    return boundRunTarget(binding, target, service.store.directory);
  }

  register('run_begin', '查授权、接口定义、取数或登记业务。旗舰版一次查：传 goal、已指定的 browserRole，只查路径加 apiLookup:"catalog"，核对接口参数加 apiLookup:"definition"，取数用 apiRead:{select:["code","name"],limit:1}。原题有补查对象全名必须写在 apiRead.formulaUri；按编码加 apiRead.where。查询省略 criteria。已绑定站点只需 goal；有网址传原 url；高级版加 domain_tag:"高级版"。复核用 run_get。', {
    domain_tag: domainTag,
    ...(employeeRouteSnapshot ? { employeeRoute: text.trim().min(1).optional().describe('ASP 员工入口：按完整菜单名或交易类型查配置快照；不代表当前账号权限，仍需实际菜单回读。') } : {}),
    // Validate against registered groups without advertising another edition's internals in tools/list.
    catalog: z.string().refine(group => catalog.actions.includes(group), '未知目录分组，请省略 catalog，按本版回执选择。')
      .optional().describe('已知分组时一次取回目录。旗舰版：字段 fields，原生动作 designer，通用申请单和模板列表 workbench，批量回读模板字段 template，审批预测 workflow。'),
    designQuery: z.string().trim().min(1).optional().describe('只读：登记时同时返回带出处的设计资料。'),
    apiLookup: z.enum(['catalog', 'definition']).optional().describe('旗舰版授权路径 catalog 或请求参数 definition，不取数据。'),
    apiRead: z.object(readFields).strict().optional().describe('实际查数。按编码补查示例：{where:{code:"AB01"},select:["name","shortname"],formulaUri:"demo.master.Partner"}。没有已知对象则省略 formulaUri。不要同时传 apiLookup。'),
    browserRole: z.enum(['configuration','employee','yonyou']).optional().describe('ASP Thailand UAT: configuration (configured account), employee (gmail1), yonyou (ASP_USER). Reuse or renew the bound account; omit profileId.'),
    requestId: text.optional().describe('省略时新建 run 并返回生成的 requestId。重试原登记须沿用原键。'),
    goal: text.describe('保留原问题的对象、动作、条件、排除项、字段和补查对象全名，不用复述派发流程。'), url: z.string().url().optional().describe('指定站点或普通网页填原网址。省略使用当前客户端该版的绑定站点。'),
    profileId: profileIdField, context: browserContext.optional(), criteria: z.array(criterion).max(30).default([]), recipeIds: z.array(text).optional(),
    ...(yoncode ? { continueFromRunId: text.optional().describe('YonCode only. Continue a previous run in its retained Ego space in the same application.') } : {}),
    improvement: improvementLink.optional(), reviewMemory: reviewMemorySchema.optional(), sessionSource: sessionSource.optional().describe("Original local JSONL log, session ID and optional first relevant line for the reviewer.")
  }, async ({ catalog: group, designQuery, employeeRoute, ...args }) => {
    const started = performance.now();
    const generated = args.requestId === undefined ? { requestId: 'begin-' + randomUUID() } : {};
    Object.assign(args, generated);
    if (!args.url) {
      if (args.continueFromRunId) {
        const previous = service.run(args.continueFromRunId);
        args.url = previous.url;
        args.domain_tag ??= previous.domain_tag;
      } else {
        Object.assign(args, await boundTarget(args));
      }
    }
    // Validate the edition before looking up an employee or starting a browser session.
    if (args.browserRole || employeeRoute) {
      const label = args.domain_tag ?? args.reviewMemory?.domain_tag;
      if (isAdvancedEdition(label) || isAdvancedEdition(resolveDomainTag({ domain_tag: label, url: args.url, goal: args.goal }))) {
        throw Object.assign(new Error('高级版请用自己的工作台或接口目录，省略旗舰版专用参数。'), { code: 'INVALID_ARGUMENT' });
      }
    }
    if ((group || designQuery) && (args.criteria.length || (group && designQuery))) {
      throw Object.assign(new Error('Choose one read-only lookup with criteria: [].'), { code: 'INVALID_ARGUMENT' });
    }
    if ((args.apiLookup || args.apiRead) && (!args.browserRole || args.criteria.length || group || designQuery ||
        (args.apiLookup && args.apiRead) ||
        employeeRoute || args.configSnapshot || args.profileId || args.continueFromRunId)) {
      throw Object.assign(Error('apiLookup 或 apiRead 只配合 browserRole 和原始查询目标使用，不与其他查询或验收混用。'),
        { code: 'INVALID_ARGUMENT' });
    }
    let route;
    if (employeeRoute) {
      if (group || designQuery || new URL(args.url).origin !== 'https://global.yonyoucloud.com') {
        throw Object.assign(new Error('ASP UAT employeeRoute requires url https://global.yonyoucloud.com/ and cannot be combined with catalog or designQuery.'), { code: 'INVALID_ARGUMENT' });
      }
      route = await readEmployeeRoute(employeeRouteSnapshot, employeeRoute);
    }
    if (route && !args.profileId && !args.browserRole && !args.continueFromRunId &&
        clientEnv().BROWSER_AI_CLI_LOGIN_BINDING) {
      args.browserRole = await employeeRouteRole(JSON.parse(clientEnv().BROWSER_AI_CLI_LOGIN_BINDING));
    }
    const request = route ? { ...args, employeeRoute: route.target } : args;
    const roleStart = performance.now();
    const resolved = args.browserRole && !service.request('run_begin', null, request).previous
      ? await require('./uat-route').resolveRole(service, request) : undefined;
    const beginStart = performance.now();
    const run = service.begin(request, undefined, resolved);
    const beginEnd = performance.now();
    Object.assign(run, generated);
    if (!group && !designQuery && !isAdvancedEdition(run.domain_tag) && clientEnv().BROWSER_AI_CLI_LOGIN_BINDING) {
      const binding = JSON.parse(clientEnv().BROWSER_AI_CLI_LOGIN_BINDING);
      if (binding.profiles && new URL(run.url).origin === binding.baseUrl) {
        const account = binding.profiles[run.accountProfileId || run.profileId];
        if (run.browserRole) {
          run.sessionGuidance = '按实际账号路由；使用返回的 profileId。身份变化请重新登记新 run，未知写入先核对。';
          if (run.browserRole !== 'configuration') {
            run.sessionGuidance += ' 员工查单直接用 browser_run 的 mdf.menu + employee:{name,department,title} + billCode。进入菜单前自动核对绑定用户、租户、姓名、非管理员、工作台标题和部门，回传 workbench，无需另写脚本。';
          }
        } else if (account?.browserRenew === true) {
          run.sessionGuidance = '浏览器只复用现有会话。掉线、人工验证或身份不符时停止，不自动登录或换号。' +
            (account.renew === true ? 'CLI 会独立核验账号及租户。' : '该身份的 CLI 自动续登已暂停，页面任务使用同一 Profile 的 browser_run。');
        } else if (!run.profileId) {
          run.sessionGuidance = '多账号任务请在首次 browser_run 传目标身份实际 profileId；不要猜默认账号。';
        }
      }
    }
    if (route) return { employeeRoute: { ...route,
      ...(route.menus.length === 1 ? { openMenu: { tool: 'browser_run', arguments: {
        runId: run.runId, requestId: 'open-employee-entry', purpose: 'execute',
        ...(run.profileId ? { profileId: run.profileId } : {}),
        mdf: { menu: route.target }
      } } } : {}),
      inspectPage: { tool: 'browser_run', arguments: {
      runId: run.runId, requestId: 'inspect-employee-entry', purpose: 'observe',
      code: "return { url: await page.url(), title: await page.title() };"
    } } }, ...run };
    const actions = catalog.yonbuilderActions();
    const { runId, domain_tag: edition } = run;
    const view = args.apiLookup || (args.apiRead && 'rows');
    const lookup = !view && catalogLookup(run, actions);
    const routeStart = performance.now();
    const edRoute = editionRoute(run, actions, !!lookup || !!group || !!designQuery, service, view);
    if (args.apiLookup || args.apiRead) {
      const ids = { ...generated, runId, edition };
      if (run.sequence || !resolved) return { ...ids, next: '该次登记已有记录。用 run_get 查看原 run，不重复查数。' };
      try {
        const reply = await inlineLookup({ runId, editionRoute: edRoute, view,
          options: args.apiRead, read: catalog.read });
        return { ...ids, ...reply, timings: { totalMs: Math.round(performance.now() - started) } };
      } catch (error) {
        error.runId = runId;
        throw error;
      }
    }
    if (edRoute.action === 'flagship_openapi' && !lookup && !group && !designQuery) {
      if (edRoute.intentKind === 'read' && !run.criteria.length && run.sessionGuidance) {
        run.sessionGuidance = '沿用本次身份，按 editionRoute 处理。' + readNext({});
      }
      const end = performance.now();
      run.timings = { roleMs: Math.round(beginStart - roleStart), beginMs: Math.round(beginEnd - beginStart),
        routeMs: Math.round(end - routeStart), totalMs: Math.round(end - started) };
      if (edRoute.start) run.scriptCache = { ...run.scriptCache, productDiscovery: edRoute.start };
    }
    if (group && edRoute.productToolActions.includes(group)) {
      const lookupResult = await catalog.read({ runId, action: group });
      return { ...generated, runId, edition, lookupResult };
    }
    if (designQuery && supportsYonbuilder(edition)) {
      const lookupResult = await catalog.read({ runId, action: 'designer', operation: 'yonbuilder_design_knowledge', args: { query: designQuery } });
      return { ...generated, runId, edition, lookupResult };
    }
    if (!lookup) return { ...run, editionRoute: edRoute };
    return { catalogLookup: lookup, editionRoute: edRoute, ...run, scriptCache: { ...run.scriptCache, productDiscovery: lookup } };
  });
  register('run_step', 'Append the next business step and its independent readback criteria to the same run. Prior steps remain required. Pass prior verification references to seal completed criteria.', {
    ...idempotent, intent: text.max(500), criteria: z.array(z.object({
      id: text, path: text, equals: z.unknown().optional(), check: z.literal('nonEmptyArray').optional()
    })).min(1).max(30), verification: z.array(z.object({ criterionId: text, observationId: text })).optional()
  }, args => service.step(args));
  register('script_find', 'Find a reusable procedure for the current business step in this run.', {
    runId: text, intent: text.max(500), context: browserContext.optional()
  }, args => service.findScript(args));
  register('browser_run', '已有 run 的单轮操作。ASP 员工查单一步核身份再点菜单：{"runId":"RUN_ID","purpose":"execute","mdf":{"menu":"菜单全名","employee":{"name":"姓名","department":"部门全名","title":"工作台标题前缀"},"billCode":"单号","headerLabels":["页面标签"]}}。只核工作台和菜单用 observe，保留 menu 和 employee，去掉单据参数。mdf 和 observe 自动生成 requestId；脚本 execute 仍须显式传唯一 requestId。通常省略 waitMs（最多 5000，仅等回包）和 timeoutMs（最多 120000）。' +
    'code 是异步函数体，免导入 ui、bip、page、task、input，args 作为 input，显式 return。execute 示例：await ui.click("#new"); await ui.fill("#amount","1000"); return await ui.waitFor("#total",{value:"1000"}); 用唯一 CSS，等消失用 {hidden:true}，不固定睡眠。YonBIP 优先 return await bip.runSteps(input.steps); 查 ok 和 failedAt，保存另行重开核实。' +
    'YonBIP MDF 免脚本：工作台 execute 传 mdf:{"menu":"菜单全名","billCode":"单号","headerLabels":["页面上的字段名"]}，已在列表省略 menu。查字段显示优先一次列齐 headerLabels，已知键可并传 headerFields:["nsummny"]。当前详情 observe 只传 mdf:{"headerLabels":["字段名"]}。看 lookup.nextAction、result.mdf.labelMatches 和 fields。未见行不代表单据不存在。' +
    '通用网页用 web:{frames:["#frame"],steps:[{do:"waitFor",selector:"h1"}]}。click、fill 用 execute 和唯一 requestId；waitFor 回读用 observe。字段显隐、必填、只读及批量 UI 配置优先使用已知持久化 JS/API 或匹配脚本。先核实模板及字段主键，批量保存并独立回读；禁止把临时 DOM 修改当成配置成功。web、mdf、code、codeFile（MCP 服务所在机器上的绝对 UTF-8 文件路径，最多 1 MiB）、缓存脚本简报中的 invoke.script 对象五选一。' +
    '多账号测试可在 run_begin 或首次 browser_run 时传 profileId（使用当前实例的实际 ID；仅新建 Ego 空间时生效，切换 Profile 请另开 run）。创建或导入 Profile 前先计数，本机总数不得超过 3 个。YonCode 查单同时省略 requestId、waitMs 时自动等结果，最多 15 秒；其他调用默认等 4 秒。已返回终态且结果充分时直接使用，不再轮询。仍运行用原 executionId 调 run_get(view:"status",waitMs:4000)，禁止重放写入。', {
    runId: idempotent.runId, requestId: text.optional().describe('省略时 observe 每次新读；同 run 相同 MDF 导航复用原执行。确需重新导航时指定新键。脚本 execute 必填。'),
    purpose: z.enum(['execute', 'observe']), code: text.optional(),
    web: webBatch.optional().describe('按顺序操作唯一可见控件；waitFor 可传 value 或 hidden:true。出错看 failedAt 和 trace。不要传登录凭据。'),
    mdf: z.object({
      menu: text.trim().min(1).optional().describe('员工工作台完整菜单名，自动点开真实菜单；可与 billCode 合用'),
      employee: z.object({
        name: text.trim().min(1), department: text.trim().min(1), title: text.trim().min(1),
        tenant: text.trim().min(1).optional().describe('题目指定的租户 ID，仅比对，不能改变账号绑定。')
      }).strict().optional().describe('ASP 普通员工现场核对。姓名、部门全名、工作台标题或前缀。绑定用户及租户自动核对，必须 ext.admin=false。与 menu 合用。'),
      billCode: text.trim().min(1).optional(),
      headerFields: z.array(text).optional(),
      headerLabels: z.array(text.trim().min(1)).optional().describe('按页面文字精确查表头，无需字段键。单号、日期、模板、状态自动返回，不必传。唯一可见匹配返回键与显示值，区分隐藏、重名、未见和不可读。'),
      gridField: text.optional()
    }).strict().optional().describe('MDF 免脚本。observe 当前页；execute 可传 menu 自动打开工作台菜单，按 billCode 点当前列表并核对详情。与 code、codeFile、script、args 互斥。'),
    codeFile: text.optional().describe('Absolute UTF-8 source file on the MCP host, up to 1 MiB; alternative to code or script. Contents participate in requestId deduplication.'),
    script: z.object({ id: text, version: text, briefingId: text.optional() }).optional(),
    scriptBriefingId: text.optional(), fallbackReason: text.optional(), context: browserContext.optional(),
    args: z.unknown().optional(), timeoutMs: z.number().int().min(1000).max(120000).optional(),
    waitMs: z.number().int().min(0).max(5000).optional().describe('Explicit wait: 0–5000 ms. Omit for automatic waiting. Does not change execution timeout or request identity.'),
    profileId: profileIdField,
    pageLabel: text.optional().describe('Ego 托管页标签（如 p1）；省略时使用 run 默认页。不是 context.pageLabel 的业务页面名。'),
    resumeAfterUserAction: z.boolean().optional(), memo: z.boolean().optional(),
    resolutions: z.array(z.object({ executionId: text, observationId: text, note: text })).optional()
  }, async ({ waitMs, mdf, web, ...args }) => {
    if (web) {
      if (mdf || ['code', 'codeFile', 'script', 'args'].some(k => args[k] !== undefined)) {
        throw Object.assign(new Error('Use web alone, without mdf, script or args.'), { code: 'INVALID_ARGUMENT' });
      }
      if (web.steps.some(s => s.hidden && s.value !== undefined)) {
        throw Object.assign(new Error('A hidden element cannot confirm a value.'), { code: 'INVALID_ARGUMENT' });
      }
      if (args.purpose === 'observe' && web.steps.some(s => s.do !== 'waitFor')) {
        throw Object.assign(new Error('Web actions require execute and requestId.'), { code: 'INVALID_ARGUMENT' });
      }
      args.args = { ...web, runUrl: service.run(args.runId).url };
      args.code = 'return await ui.runSteps(input);';
    }
    if (mdf) {
      if (isAdvancedEdition(service.run(args.runId).domain_tag)) {
        throw Object.assign(new Error('此版本不支持 mdf。按本次 editionRoute 使用网页工具。'), { code: 'INVALID_ARGUMENT' });
      }
      if (['code', 'codeFile', 'script', 'args'].some(k => args[k] !== undefined)) {
        throw Object.assign(new Error('Use mdf alone, without a script or args.'), { code: 'INVALID_ARGUMENT' });
      }
      const inspectEntry = mdf.employee && args.purpose === 'observe';
      if (mdf.employee && (!mdf.menu || (inspectEntry && (mdf.billCode || mdf.gridField ||
          mdf.headerFields?.length || mdf.headerLabels?.length)))) {
        throw Object.assign(new Error('Employee checks require menu. For observe use only menu and employee; include billCode with execute.'), { code: 'INVALID_ARGUMENT' });
      }
      const purpose = !inspectEntry && (mdf.menu || mdf.billCode) ? 'execute' : 'observe';
      if (args.purpose !== purpose) {
        throw Object.assign(new Error('This mdf request requires purpose=' + purpose), { code: 'INVALID_ARGUMENT' });
      }
      args.args = mdf;
      if (mdf.menu && employeeRouteSnapshot && new URL(service.run(args.runId).url).origin === 'https://global.yonyoucloud.com') {
        const route = await readEmployeeRoute(employeeRouteSnapshot, mdf.menu);
        const ids = new Set(route.menus.map(row => row.serviceCode).filter(Boolean));
        if (ids.size > 1) throw Object.assign(new Error('Ambiguous menu; specify the exact serviceCode.'), { code: 'INVALID_ARGUMENT' });
        const leaf = route.menus[0];
        if (leaf) args.args = { ...mdf, serviceCode: leaf.serviceCode,
          labels: [leaf.nameEn, leaf.nameZh].filter(Boolean), domain: leaf.path?.split(' > ')[0]?.split(' (')[0] };
      }
      if (mdf.employee) {
        const run = service.run(args.runId);
        const account = run.browserRole && browserBinding(run.url, run.accountProfileId, clientEnv());
        if (!account) throw Object.assign(new Error('Use a bound ASP UAT browserRole run for employee checks.'), { code: 'INVALID_ARGUMENT' });
        const { tenant, ...employee } = mdf.employee;
        if (tenant && tenant !== account.tenantId) {
          throw Object.assign(new Error('Requested tenant differs from the bound ASP UAT account.'), { code: 'INVALID_ARGUMENT', executionStarted: false });
        }
        args.args = { ...args.args, employee: { ...employee, userId: account.userId, tenantId: account.tenantId } };
      }
      if (mdf.billCode) {
        args.mdfLookup = true;
        const keys = require('./mdf-lookup').stateKeys(service.run(args.runId).goal);
        if (keys.length) args.args = { ...args.args, stateKeys: keys };
      }
      args.code = inspectEntry ? 'return await bip.inspectEmployee(input);' :
        mdf.menu ? 'return await bip.openMenu(input);' :
        mdf.billCode ? 'return await bip.openBill(input.billCode, input);' :
        'const view = await bip.inspectFormCompact(input); return {ok: !!view.mdf?.available, mdf: view.mdf, nextAction: view.nextAction};';
    }
    // Let a new YonCode lookup finish its menu + detail trip without asking
    // the model to poll. Explicit waits and existing keyed calls keep their contract.
    const inlineBill = yoncode && mdf?.billCode && args.requestId === undefined;
    if (args.requestId === undefined) {
      // A read must be fresh. Navigation clicks, in contrast, must survive a
      // lost response or a new connection without running the action twice.
      if (args.purpose === 'observe') args.requestId = 'observe-' + randomUUID();
      else if (mdf) args.requestId = 'mdf-' + fingerprint({ runId: args.runId, pageLabel: args.pageLabel, mdf });
      else throw Object.assign(new Error('Script execution requires requestId.'), { code: 'INVALID_ARGUMENT', executionStarted: false });
    }
    return service.browserRun(args, { waitMs: waitMs ?? (inlineBill ? 15000 : 4000) });
  });
  register('run_get', 'Read saved run results without replaying. Poll with view:"summary" and executionId for states, errors and result locators without result bodies. Without executionId, summary returns the latest round by default plus counts for all states. Pass its changeToken as ifChangedSince to suppress an unchanged summary; then read view:"status" once for result/acceptance details. A succeeded execution alone does not establish business success. For several rounds of one run or its prior acceptance, omit executionId and request view:"status" for results, observation IDs, outcome and sealed readbacks together. If these fields answer the question, reply without re-reading individual rounds. Omit view for full history; evidence_query is for missing or requested event details.', {
    runId: text, executionId: text.optional(), view: z.enum(['status', 'summary']).optional(), ...pagination,
    waitMs: z.number().int().min(0).max(5000).optional().describe('With executionId, wait once for the original in-flight round (default 0). Use status for a result without an extra poll. Never relaunches work.'),
    ifChangedSince: text.optional().describe('Only for view:summary. Return notModified when the visible summary is unchanged.')
  }, args => service.get(args));
  register('run_finish', '正式交接须传 {runId,outcome}；只读查询无验收条件无需调用。outcome 取 succeeded、failed、unknown 或 cancelled。 Success requires matching independent readbacks after the last write. Tool execution success or a save banner is not business success; never claim success in the final answer when the target readback failed, was denied, is missing or mismatches. For unknown, partialHandoff records the primary reason, remaining work and observed steps. Returns a bounded acknowledgement with state, feedback, acceptance and a run_get locator; read the complete evidence with run_get instead of replaying finish.' +
    (yoncode ? ' In YonCode, omit keepPages for the normal handoff window. An explicit [] can release idle pages sooner.' : ''), {
    runId: idempotent.runId, requestId: text.optional().describe('同一执行轮次的相同交接自动去重。显式重试清理时须指定新键。'),
    outcome: z.enum(['succeeded', 'failed', 'unknown', 'cancelled'], {
      required_error: '正式交接必须提供 outcome。无验收条件的只读查询不用交接。'
    }),
    partialHandoff: partialHandoff.optional(),
    verification: z.array(z.object({ criterionId: text, observationId: text })).default([]),
    decision: z.enum(['confirmed', 'corrected', 'learned', 'no-change']).optional(),
    usedMemoryIds: z.array(text).default([]), updates: z.array(z.record(z.unknown())).max(10).default([]),
    note: text.optional(), keepPages: z.array(text).optional().describe('每个代理保留 2 页。YonCode 传 [] 交还空闲空间，最多保留 30 秒；可用内存不足 6 GiB 时交还 5 秒后检查回收，低于 3 GiB 或页数满额时可立即检查。'), retryCleanup: z.boolean().optional()
  }, (args, extra) => {
    if (args.requestId === undefined) {
      if (args.retryCleanup) throw Object.assign(new Error('Cleanup retry requires a new requestId.'), { code: 'INVALID_ARGUMENT' });
      args.requestId = 'finish-' + fingerprint({ sequence: service.run(args.runId).sequence, args });
    }
    return service.finish(args, { envelopeId: extra?.requestId });
  });
  register('memory_search', '只查已有流程和评审经验。已绑定站点可省略 url，goal 为空字符串时浏览本版。新任务直接 run_begin，已含召回结果。', {
    url: z.string().url().optional(), goal: z.string(), context: browserContext.optional(), domain_tag: domainTag, limit: z.number().int().min(1).max(10).optional()
  }, async args => {
    const url = args.url ?? args.context?.url;
    return service.searchMemory(url ? { ...args, url } : { ...args, ...await boundTarget(args) });
  });
  register('memory_get', 'Read the complete procedure, revision and provenance for one memory.', {
    memoryId: text
  }, args => service.getMemory(args));
  register('recipe_draft', 'Draft a reusable procedure from a run, with captured request evidence and source execution IDs.', {
    ...idempotent, name: text, proposedRecipe: z.record(z.unknown()).optional()
  }, args => service.draftRecipe(args));
  return server;
}

async function main() {
  const args = process.argv.slice(2);
  const options = { waitMs: 4000, clientContext: { role: 'standalone' } };
  let toolset = 'execution';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir' && args[i + 1]) options.dataDir = args[++i];
    else if (args[i] === '--tools' && args[i + 1]) toolset = args[++i];
    else if (args[i] === '--yoncode') options.yoncodeCleanup = true;
    else if (args[i] === '--help' || args[i] === '-h') {
      process.stdout.write(`Usage: node src/mcp.js [--data-dir ABSOLUTE_DIRECTORY] [--tools all|execution|query|query-direct|review] [--yoncode]\nRequires Node ${packageInfo.engines.node}. Browser execution requires ego-browser. Transport: MCP stdio.\n`);
      return;
    } else throw new Error(`Unknown argument: ${args[i]}`);
  }
  const service = isQuery(toolset) ? null : createService(options);
  const server = createMcpServer(service, toolset);
  if (service && toolset !== 'review') await service.recoverOrphans();
  const transport = new StdioServerTransport();
  server.onclose = () => service?.close();
  if (service && options.yoncodeCleanup) process.stdin.once('end', () => service.close());
  await server.connect(transport);
}

if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
module.exports = { createMcpServer, main };
