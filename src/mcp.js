#!/usr/bin/env node
'use strict';

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { partialHandoff } = require('./partial-handoff');
const { createService } = require('./service');
const { registerEvaluationTools, reviewMemorySchema, sessionSource } = require('./review');
const { link: improvementLink } = require('./review/improvements');
const { productCatalog, catalogLookup, editionRoute, supportsYonbuilder } = require('./product-catalog');
const { designerAction } = require('./designer-action');
const { designKnowledge } = require('./design-knowledge');
const { interactionRule } = require('./interaction-rule');
const packageInfo = require('../package.json');

const text = z.string().min(1);
const domainTag = text.optional().describe('【第一步先选】产品版本标签，同一 run 默认服务单一版本：旗舰版/超级版填 "超级版和旗舰版"（主力默认），高级版/NC Cloud/IP 主机填 "高级版"，YonBuilder 离线开发填 "YonBuilder"。');
const idempotent = { runId: text, requestId: text };
const pagination = { cursor: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(500).optional() };
const browserContext = z.object({
  pageLabel: text.optional().describe('业务流程页面名，仅用于匹配缓存流程；不是 Ego 页标签。'),
  intent: text.max(500).optional(), url: z.string().url().optional(), node: z.string().optional(), productVersion: z.string().optional()
});
const criterion = z.object({ id: text, path: z.string(), equals: z.unknown() });
function createMcpServer(service = createService(), toolset = 'execution') {
  const instructions = {
    all: 'Browser AI provides YonBuilder queries, durable browser runs and evidence review.',
    execution: 'First choose domain_tag at run_begin (default primary edition: "超级版和旗舰版"; use "高级版" for NC Cloud/IP environments). Then follow run_begin.editionRoute to use product_tools fast paths (including local baselines, targeted snapshots and guarded preview/apply) or script_find before raw DOM loops.',
    review: 'Review browser run evidence, submit assessments and track improvements.'
  };
  if (!Object.hasOwn(instructions, toolset)) throw new Error('Expected --tools all, execution or review.');
  const name = toolset === 'review' ? 'browser-ai-review' : 'browser-ai';
  const server = new McpServer({ name, version: packageInfo.version }, {
    instructions: instructions[toolset] + ' Tool results are returned in structuredContent.data.'
  });
  const register = (name, description, inputSchema, method, resultSchema) => server.registerTool(name, {
    description, inputSchema, outputSchema: { data: resultSchema
      ? z.union([resultSchema, z.object({ code: text, message: z.string() }).passthrough()]) : z.unknown() }
  }, async args => {
    try {
      const data = await method(args);
      const structuredContent = { data };
      return { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
    } catch (error) {
      const data = { code: error.code || 'INTERNAL_ERROR', message: error.message,
        ...(error.cli ? { cli: error.cli } : {}),
        ...(error.currentRevision === undefined ? {} : { currentRevision: error.currentRevision }),
        ...(error.runId === undefined ? {} : { runId: error.runId }),
        ...(error.blockingExecutions === undefined ? {} : { blockingExecutions: error.blockingExecutions }),
        ...(error.readbacks === undefined ? {} : { readbacks: error.readbacks }),
        ...(error.executionStarted === undefined ? {} : { executionStarted: error.executionStarted }),
        ...(Array.isArray(error.candidates) ? { candidates: error.candidates } : {}),
        ...(Array.isArray(error.issues) ? { issues: error.issues } : {}) };
      return { isError: true, structuredContent: { data }, content: [{ type: 'text', text: JSON.stringify({ data }) }] };
    }
  });
  register('evidence_query', 'Read paginated run or execution records. view=api returns observed request methods, paths, parameter shapes, statuses and capture gaps.', {
    runId: text, view: z.enum(['records', 'trace', 'api']).default('records'), ...pagination, executionId: text.optional()
  }, args => service.queryEvidence(args));
  if (toolset !== 'execution') registerEvaluationTools(register, service);
  if (toolset === 'review') return server;
  const catalog = productCatalog(register, service, toolset);
  catalog.add('yonbuilder_design_knowledge', '按组件和问题检索本地设计资料。命中属性已回答问题就引用版本和文档 ID。defaultSource:"none" 表示资料未给静态默认值，不能据此判断未配置时的运行时行为。', {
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
  require('./yonbuilder').registerYonbuilder(catalog.add, service);
  catalog.add('yonbuilder_designer_action', '查询页面已注册的 ai.* 动作及参数：外层 runId，args 传新的唯一 requestId，省略内层 action。pageLabel 可选；执行动作才传 action，payload 默认为 {}。此 operation 即便只枚举也会运行浏览器轮次，需要已打开且获授权的设计器。只查入口时给目录示例即可。', {
    ...idempotent, pageLabel: text.optional(), action: z.string().regex(/^ai\.[A-Za-z0-9_.]+$/).optional(),
    payload: z.record(z.unknown()).default({})
  }, ({ action, payload, ...round }) => service.browserRun({
    ...round, purpose: !action || action === 'ai.page.info' ? 'observe' : 'execute', args: { action, payload },
    code: `return await page.evaluate(${designerAction.toString()}, input);`
  }));

  register('run_begin', '【第一步先选 domain_tag】登记产品版本 domain_tag（旗舰版/超级版填 "超级版和旗舰版"，高级版/NC Cloud/IP 环境填 "高级版"，YonBuilder 填 "YonBuilder"）、唯一 requestId、目标 goal、url 与验收 criteria。未识别且未填版本时 product_tools 不会开放配置操作。只查入口用 criteria: []，在 goal 保留“只查入口”；如返回 catalogLookup，按它查一次目录。返回中的 editionRoute 会给出本版本可直接使用的 product_tools 快车道。复核已有 run 不要重新登记。', {
    domain_tag: domainTag,
    requestId: text, goal: text, url: z.string().url(), criteria: z.array(criterion).max(30),
    context: browserContext.optional(), recipeIds: z.array(text).optional(),
    catalog: z.literal('fields').optional().describe('只读：登记时同时返回完整字段目录。'),
    designQuery: z.string().trim().min(1).optional().describe('只读：登记时同时返回带出处的设计资料。'),
    continueFromRunId: text.optional().describe('YonCode only. Explicitly continue a previous run on its still-retained Ego space in the same application.'),
    improvement: improvementLink.optional(), reviewMemory: reviewMemorySchema.optional(), sessionSource: sessionSource.optional().describe("Original local JSONL log, session ID and optional first relevant line for the reviewer.")
  }, async ({ catalog: group, designQuery, ...args }) => {
    if ((group || designQuery) && (args.criteria.length || (group && designQuery))) {
      throw Object.assign(new Error('Choose one read-only lookup with criteria: [].'), { code: 'INVALID_ARGUMENT' });
    }
    const run = service.begin(args);
    if (group || designQuery) {
      const edition = run.domain_tag;
      if (!supportsYonbuilder(edition)) return run;
      const lookupResult = group ? await catalog.read({ runId: run.runId, action: 'fields' }) :
        await catalog.read({ runId: run.runId, action: 'designer', operation: 'yonbuilder_design_knowledge', args: { query: designQuery } });
      return { runId: run.runId, edition, lookupResult };
    }
    const route = editionRoute(run);
    const lookup = catalogLookup(run);
    if (!lookup) return { ...run, editionRoute: route };
    return { catalogLookup: lookup, editionRoute: route, ...run, scriptCache: { ...run.scriptCache, productDiscovery: lookup } };
  });
  catalog.add('yonbuilder_interaction_rule', 'Read a rule, capture one successful unchanged save in page memory, rename with readback, or release the capture. Use the same designer document for all rounds.', {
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
  register('browser_run', '在已有 run 中执行一个 ego 轮次。传 code（可用 task、page、input）或缓存脚本简报中的 invoke.script。args 作为 input。用返回的 executionId 查询状态、结果和网络记录。', {
    ...idempotent, purpose: z.enum(['execute', 'observe']), code: text.optional(),
    script: z.object({ id: text, version: text, briefingId: text.optional() }).optional(),
    scriptBriefingId: text.optional(), fallbackReason: text.optional(), context: browserContext.optional(),
    args: z.unknown().optional(), timeoutMs: z.number().int().min(1000).max(120000).optional(),
    pageLabel: text.optional().describe('Ego 托管页标签（如 p1）；省略时使用 run 默认页。不是 context.pageLabel 的业务页面名。'),
    resumeAfterUserAction: z.boolean().optional(), memo: z.boolean().optional(),
    resolutions: z.array(z.object({ executionId: text, observationId: text, note: text })).optional()
  }, args => service.browserRun(args));
  register('run_get', 'Read saved run results without replaying. For several rounds of one run or its prior acceptance, omit executionId and request view:"status" for results, observation IDs, outcome and sealed readbacks together. If these fields answer the question, reply without re-reading individual rounds. Omit view for full history; evidence_query is for missing or requested event details.', {
    runId: text, executionId: text.optional(), view: z.literal('status').optional(), ...pagination
  }, args => service.get(args));
  register('run_finish', 'Close a run with its outcome and criterion-to-observation references. Success requires matching independent readbacks after the last write. For unknown, partialHandoff records remaining work. In YonCode, deferred cleanup starts its 30-second grace period when the session ends. A follow-on run can continue from this runId.', {
    ...idempotent, outcome: z.enum(['succeeded', 'failed', 'unknown', 'cancelled']),
    partialHandoff: partialHandoff.optional(),
    verification: z.array(z.object({ criterionId: text, observationId: text })).default([]),
    decision: z.enum(['confirmed', 'corrected', 'learned', 'no-change']).optional(),
    usedMemoryIds: z.array(text).default([]), updates: z.array(z.record(z.unknown())).max(10).default([]),
    note: text.optional(), keepPages: z.array(text).optional(), retryCleanup: z.boolean().optional()
  }, args => service.finish(args));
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
  const options = {};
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
