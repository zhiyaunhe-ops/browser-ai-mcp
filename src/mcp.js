#!/usr/bin/env node
'use strict';

// Share only the installed stdio profiles. Explicit data directories, the
// combined development toolset and non-Windows installations remain standalone.
const residentRoles = new Map([
  ['--tools execution --yoncode', 'yoncode'], ['--tools execution --dsh', 'dsh'],
  ['--tools execution', 'execution'], ['--tools review', 'review']
]);
const residentRole = residentRoles.get(process.argv.slice(2).join(' '));
if (require.main === module && process.platform === 'win32' && residentRole) {
  require('./yoncode-resident').bridge(residentRole).catch(error => {
    console.error('Browser AI resident connection failed:', error.message);
    process.exitCode = 1;
  });
  return;
}

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { withClient, clientEnv } = require('./client-context');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { partialHandoff } = require('./partial-handoff');
const { createService } = require('./service');
const { registerEvaluationTools, reviewMemorySchema, sessionSource } = require('./review');
const { link: improvementLink } = require('./review/improvements');
const { updateTemplateField } = require('./asp-template');
const { verifyTemplateBatch } = require('./asp-template-batch');
const { workbenchScript, billQueryScript } = require('./asp-scripts');
const { supportsYonbuilder } = require('./yonbuilder-specialties');
const { productCatalog, catalogLookup, editionRoute } = require('./product-catalog');
const { designKnowledge } = require('./design-knowledge');
const { designerAction } = require('./designer-action');
const { registerYonbuilder, registerYonbuilderWorkflow } = require('./yonbuilder');
const { interactionRule } = require('./interaction-rule');
const { readEmployeeRoute } = require('./employee-route');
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
const criterion = z.object({ id: text, path: z.string(), equals: z.unknown() });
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

function createMcpServer(service = createService(), toolset = 'execution', menuSnapshot = clientEnv().BROWSER_AI_ASP_MENU_SNAPSHOT) {
  const yoncode = service.yoncodeCleanup;
  const employeeRouteSnapshot = yoncode ? menuSnapshot : undefined;
  const instructions = {
    all: yoncode ? 'Browser AI provides YonBuilder queries, durable browser runs and evidence review.' :
      'Browser AI provides YonBuilder queries, ASP workbench operations, durable browser runs and evidence review.',
    execution: yoncode ? 'Start new work with run_begin (minimal: {requestId, goal, url, domain_tag, profileId?, criteria:[]}); read an existing run with run_get. Combine known actions, condition waits and compact final state in one browser_run. For a running round use run_get with its executionId, view:"status" and waitMs:4000 instead of repeated polls. For multi-field PC template checks use product_tools config_sync/snapshot with select once. For supported batch changes use config_sync/preview before apply. For 高级版 (NC Cloud) use domain_tag:"高级版" and follow editionRoute fast paths (offline baselines, targeted snapshots, guarded preview/apply) before raw DOM loops. Use product_tools only for targeted discovery or an efficient native operation. Read exact template/field IDs first; batch mutations, then independently reopen/read saved configuration and verify employee UI. DOM-only changes are not configuration. For 旗舰版/超级版 use domain_tag:"超级版和旗舰版".' :
      'Start new work with run_begin; read an existing run with run_get. Use a matched procedure or discover operations using product_tools with the runId. For standalone YonBuilder designer tasks use the MCP designer catalog, not a host Copilot probe.',
    review: 'Review browser run evidence, submit assessments and track improvements.'
  };
  if (!Object.hasOwn(instructions, toolset)) throw new Error('Expected --tools all, execution or review.');
  const name = toolset === 'review' ? 'browser-ai-review' : 'browser-ai';
  const server = new McpServer({ name, version: packageInfo.version }, {
    instructions: instructions[toolset] + (yoncode && toolset === 'all' ? ' For authorized YonBuilder field visibility, required/read-only, and similar UI configuration, prefer browser_run with a known persistent JS/API path or matched script; use product_tools for targeted discovery or an efficient native operation. Batch exact targets and independently verify saved configuration and employee UI; DOM-only changes do not count.' : '') + ' Tool results are returned in structuredContent.data.'
  });
  const register = (name, description, inputSchema, method, resultSchema) => server.registerTool(name, {
    description, inputSchema, outputSchema: { data: resultSchema
      ? z.union([resultSchema, z.object({ code: text, message: z.string() }).passthrough()]) : z.unknown() }
  }, async (args, extra) => {
    if (service.sharedSession) service.activeCalls++;
    try {
      const data = await withClient(service.clientContext, () => method(args, extra));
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
      if (service.sharedSession && --service.activeCalls === 0 && service.clientGone) service.onIdleDisconnect();
    }
  });
  register('evidence_query', 'Read paginated run or execution records. view=api returns observed request methods, paths, parameter shapes, statuses and capture gaps.', {
    runId: text, view: z.enum(['records', 'trace', 'api']).default('records'), ...pagination, executionId: text.optional()
  }, args => service.queryEvidence(args));
  if (toolset !== 'execution') registerEvaluationTools(register, service);
  if (toolset === 'review') return server;
  const catalog = productCatalog(register, service, toolset);
  const registerProduct = yoncode || service.clientContext?.role === 'dsh' ? catalog.add : catalog.expose;
  registerProduct('yonbuilder_design_knowledge', '按组件和问题检索本地设计资料。命中属性已回答问题就引用版本和文档 ID。defaultSource:"none" 表示资料未给静态默认值，不能据此判断未配置时的运行时行为。', {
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
  register('run_begin', '【第一步先选 domain_tag】登记产品版本 domain_tag（旗舰版/超级版填 "超级版和旗舰版"，高级版/NC Cloud/IP 环境填 "高级版"，YonBuilder 填 "YonBuilder"）、唯一 requestId、目标 goal、url、可选 profileId 与验收 criteria（默认 []，每项 {id, path, equals}）。最小示例：{"domain_tag":"超级版和旗舰版","requestId":"r1","goal":"...","url":"https://global.yonyoucloud.com/","criteria":[]}。只查入口用 criteria: []，在 goal 保留“只查入口”；复核已有 run 不要重新登记。', {
    domain_tag: domainTag,
    ...(employeeRouteSnapshot ? { employeeRoute: text.trim().min(1).optional().describe('ASP 员工入口：按完整菜单名或交易类型查配置快照；不代表当前账号权限，仍需实际菜单回读。') } : {}),
    catalog: z.literal('fields').optional().describe('只读：登记时同时返回完整字段目录。'),
    designQuery: z.string().trim().min(1).optional().describe('只读：登记时同时返回带出处的设计资料。'),
    requestId: text, goal: text, url: z.string().url(), profileId: profileIdField, context: browserContext.optional(), criteria: z.array(criterion).max(30).default([]), recipeIds: z.array(text).optional(),
    ...(yoncode ? { continueFromRunId: text.optional().describe('YonCode only. Continue a previous run in its retained Ego space in the same application.') } : {}),
    improvement: improvementLink.optional(), reviewMemory: reviewMemorySchema.optional(), sessionSource: sessionSource.optional().describe("Original local JSONL log, session ID and optional first relevant line for the reviewer.")
  }, async ({ catalog: group, designQuery, employeeRoute, ...args }) => {
    if ((group || designQuery) && (args.criteria.length || (group && designQuery))) {
      throw Object.assign(new Error('Choose one read-only lookup with criteria: [].'), { code: 'INVALID_ARGUMENT' });
    }
    let route;
    if (employeeRoute) {
      if (group || designQuery || new URL(args.url).origin !== 'https://global.yonyoucloud.com') {
        throw Object.assign(new Error('ASP UAT employeeRoute requires url https://global.yonyoucloud.com/ and cannot be combined with catalog or designQuery.'), { code: 'INVALID_ARGUMENT' });
      }
      route = await readEmployeeRoute(employeeRouteSnapshot, employeeRoute);
    }
    const run = service.begin(route ? { ...args, employeeRoute: route.target } : args);
    if (!group && !designQuery && clientEnv().BROWSER_AI_CLI_LOGIN_BINDING) {
      const binding = JSON.parse(clientEnv().BROWSER_AI_CLI_LOGIN_BINDING);
      if (binding.profiles && new URL(run.url).origin === binding.baseUrl) {
        const account = binding.profiles[run.profileId];
        if (account?.browserRenew === true) {
          run.sessionGuidance = '浏览器先复用当前 Profile 的登录态，确认进入登录页才续登。人工验证或身份不符时停止。' +
            (account.renew === true ? 'CLI 会独立核验账号及租户。' : '该身份的 CLI 自动续登已暂停，页面任务使用同一 Profile 的 browser_run。');
        } else if (!run.profileId) {
          run.sessionGuidance = '多账号任务请在首次 browser_run 传目标身份实际 profileId；不要猜默认账号。';
        }
      }
    }
    if (route) return { employeeRoute: { ...route, inspectPage: { tool: 'browser_run', arguments: {
      runId: run.runId, requestId: 'inspect-employee-entry', purpose: 'observe',
      code: "return { url: await page.url(), title: await page.title() };"
    } } }, ...run };
    if (group || designQuery) {
      const edition = run.domain_tag;
      if (!supportsYonbuilder(edition)) return run;
      const lookupResult = group ? await catalog.read({ runId: run.runId, action: 'fields' }) :
        await catalog.read({ runId: run.runId, action: 'designer', operation: 'yonbuilder_design_knowledge', args: { query: designQuery } });
      return { runId: run.runId, edition, lookupResult };
    }
    const edRoute = editionRoute(run, catalog.yonbuilderActions());
    const lookup = catalogLookup(run);
    if (!lookup) return { ...run, editionRoute: edRoute };
    return { catalogLookup: lookup, editionRoute: edRoute, ...run, scriptCache: { ...run.scriptCache, productDiscovery: lookup } };
  });
  if (yoncode) {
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
  }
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
  register('run_step', 'Append the next business step and its independent readback criteria to the same run. Prior steps remain required. Pass prior verification references to seal completed criteria.', {
    ...idempotent, intent: text.max(500), criteria: z.array(z.object({
      id: text, path: text, equals: z.unknown().optional(), check: z.literal('nonEmptyArray').optional()
    })).min(1).max(30), verification: z.array(z.object({ criterionId: text, observationId: text })).optional()
  }, args => service.step(args));
  register('script_find', 'Find a reusable procedure for the current business step in this run.', {
    runId: text, intent: text.max(500), context: browserContext.optional()
  }, args => service.findScript(args));
  register('browser_run', '在已有 run 中执行一个 ego 轮次。字段显隐、必填、只读及批量 UI 配置优先使用已知持久化 JS/API 或匹配脚本，而不是逐项点按。先只读核实模板及字段主键，随后批量保存并独立回读；禁止把临时 DOM 修改当成配置成功。JS 只读示例：code="return await page.evaluate(() => ({url: location.href, title: document.title}));"。必传 runId、唯一 requestId 和 purpose（只读 observe，操作 execute）。传 code（异步函数体，可用 task、page、input；要回读结果须显式 return）、codeFile（MCP 服务所在机器上的绝对 UTF-8 文件路径，最多 1 MiB）或缓存脚本简报中的 invoke.script，三选一。args 作为 input。多账号测试可在 run_begin 或首次 browser_run 时传 profileId（使用当前实例的实际 ID；仅新建 Ego 空间时生效，切换 Profile 请另开 run）。创建或导入 Profile 前先计数，本机总数不得超过 3 个。默认短同步等待 4000ms；已返回终态且结果充分时直接使用，不再轮询。仍运行时使用原 executionId 查询 summary，禁止重放写入。', {
    ...idempotent, purpose: z.enum(['execute', 'observe']), code: text.optional(),
    codeFile: text.optional().describe('Absolute UTF-8 source file on the MCP host, up to 1 MiB; alternative to code or script. Contents participate in requestId deduplication.'),
    script: z.object({ id: text, version: text, briefingId: text.optional() }).optional(),
    scriptBriefingId: text.optional(), fallbackReason: text.optional(), context: browserContext.optional(),
    args: z.unknown().optional(), timeoutMs: z.number().int().min(1000).max(120000).optional(),
    waitMs: z.number().int().min(0).max(5000).optional().describe('Short synchronous response wait; default 4000 ms. 0 returns immediately. Does not change execution timeout or request identity.'),
    profileId: profileIdField,
    pageLabel: text.optional().describe('Ego 托管页标签（如 p1）；省略时使用 run 默认页。不是 context.pageLabel 的业务页面名。'),
    resumeAfterUserAction: z.boolean().optional(), memo: z.boolean().optional(),
    resolutions: z.array(z.object({ executionId: text, observationId: text, note: text })).optional()
  }, ({ waitMs = 4000, ...args }) => service.browserRun(args, { waitMs }));
  register('run_get', 'Read saved run results without replaying. Poll with view:"summary" and executionId for states, errors and result locators without result bodies. Without executionId, summary returns the latest round by default plus counts for all states. Pass its changeToken as ifChangedSince to suppress an unchanged summary; then read view:"status" once for result/acceptance details. A succeeded execution alone does not establish business success. For several rounds of one run or its prior acceptance, omit executionId and request view:"status" for results, observation IDs, outcome and sealed readbacks together. If these fields answer the question, reply without re-reading individual rounds. Omit view for full history; evidence_query is for missing or requested event details.', {
    runId: text, executionId: text.optional(), view: z.enum(['status', 'summary']).optional(), ...pagination,
    waitMs: z.number().int().min(0).max(5000).optional().describe('With executionId, wait once for the original in-flight round (default 0). Use status for a result without an extra poll. Never relaunches work.'),
    ifChangedSince: text.optional().describe('Only for view:summary. Return notModified when the visible summary is unchanged.')
  }, args => service.get(args));
  register('run_finish', 'Close a run with its outcome and criterion-to-observation references. Success requires matching independent readbacks after the last write. For unknown, partialHandoff records the primary reason, remaining work and observed steps. Returns a bounded acknowledgement with state, feedback, acceptance and a run_get locator; read the complete evidence with run_get instead of replaying finish.' +
    (yoncode ? ' In YonCode, the Ego space is retained for 30 seconds after the session ends.' : ''), {
    ...idempotent, outcome: z.enum(['succeeded', 'failed', 'unknown', 'cancelled']),
    partialHandoff: partialHandoff.optional(),
    verification: z.array(z.object({ criterionId: text, observationId: text })).default([]),
    decision: z.enum(['confirmed', 'corrected', 'learned', 'no-change']).optional(),
    usedMemoryIds: z.array(text).default([]), updates: z.array(z.record(z.unknown())).max(10).default([]),
    note: text.optional(), keepPages: z.array(text).optional(), retryCleanup: z.boolean().optional()
  }, (args, extra) => service.finish(args, { envelopeId: extra?.requestId }));
  register('memory_search', 'Find procedures and review lessons by URL, goal and product edition. An empty goal browses the edition.', {
    url: z.string().url(), goal: z.string(), context: browserContext.optional(), domain_tag: domainTag, limit: z.number().int().min(1).max(10).optional()
  }, args => service.searchMemory(args));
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
  const options = { waitMs: 4000 };
  let toolset = 'execution';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir' && args[i + 1]) options.dataDir = args[++i];
    else if (args[i] === '--tools' && args[i + 1]) toolset = args[++i];
    else if (args[i] === '--yoncode') options.yoncodeCleanup = true;
    else if (args[i] === '--help' || args[i] === '-h') {
      process.stdout.write(`Usage: node src/mcp.js [--data-dir ABSOLUTE_DIRECTORY] [--tools all|execution|review] [--yoncode]\nRequires Node ${packageInfo.engines.node}. Browser execution requires ego-browser. Transport: MCP stdio.\n`);
      return;
    } else throw new Error(`Unknown argument: ${args[i]}`);
  }
  const service = createService(options);
  const server = createMcpServer(service, toolset);
  if (toolset !== 'review') await service.recoverOrphans();
  const transport = new StdioServerTransport();
  server.onclose = () => service.close();
  if (options.yoncodeCleanup) process.stdin.once('end', () => service.close());
  await server.connect(transport);
}

if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
module.exports = { createMcpServer, main };
