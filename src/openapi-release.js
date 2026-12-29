'use strict';

const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { z } = require('zod');
const { browserBinding } = require('./uat-browser-session');
const { clientEnv } = require('./client-context');
const { advancedBindingFile } = require('./cli-login-env');

const operation = 'openapi_release';
const guidance = '单接口开放：用 openapi_release 传 apiId 和 application 默认预演。授权写入用 mode:apply，发布另用 plan-publish → publish。写入传同一 run 的 planExecutionId 和唯一 requestId，随后 verify 独立回读。';
const matches = intent => {
  if (/openapi_release|单接口开放|接口开放给|开放该接口|开放此接口/i.test(intent)) return true;
  // Phrases like "已授权开放接口" or "通过/定位开放接口" refer to using or finding an existing OpenAPI, not publishing or granting one.
  const cleaned = intent
    .replace(/开放接口(?=批量|查询|搜索|目录|路径|详情|列表|定义|工具|参数)/g, 'OpenAPI')
    .replace(/(?:已授权|已发布|可用|对应|相关|相应|目标|现有|现成)(?:的)?\s*(?:开放)?(?:接口|open\s*api)/gi, 'OpenAPI')
    .replace(/(?:已授权|已发布)(?:的)?(?:目录)?|授权目录/g, '')
    .replace(/(?:优先)?(?:通过|使用|用|走|调用|经由|定位|查询|查|找)\s*(?:开放)?接口/g, 'OpenAPI');
  return /(?:开放|发布|授权|关联).{0,18}(?:接口|open\s*api)|(?:接口|open\s*api).{0,18}(?:开放|发布|授权|关联)/i.test(cleaned);
};
const script = pathToFileURL(require.resolve('../scripts/openapi-release.mjs')).href;
const code = 'const api = await import(' + JSON.stringify(script) + '); return api.runBound(page, input);';
const text = z.string().trim().min(1);
const schema = z.object({
  runId: text, apiId: z.string().regex(/^[\w-]+$/), application: text,
  mode: z.enum(['plan', 'apply', 'verify', 'plan-publish', 'publish']).default('plan'),
  requestId: text.optional(), planExecutionId: text.optional(),
  publisherPath: text.optional(), expectedPath: text.optional()
}).strict();

function invalid(message) {
  throw Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' });
}

function register(operations, service, edition) {
  operations.set(operation, { schema, description: guidance,
    async method({ runId, apiId, application, mode, requestId, planExecutionId, publisherPath, expectedPath }) {
      const run = service.run(runId);
      if (run.apiOnly) invalid('Use a dedicated workbench run for API administration.');
      const args = { edition, origin: new URL(run.url).origin, apiId, application, mode };
      if (edition === 'flagship') {
        const binding = browserBinding(run.url, run.accountProfileId, clientEnv());
        if (!binding || run.browserRole !== 'configuration') invalid('Use a verified configuration role.');
        Object.assign(args, { tenantId: binding.tenantId, userId: binding.userId });
      } else {
        args.file = advancedBindingFile();
        if (!args.file) invalid('Advanced UAT binding required.');
      }
      const write = mode === 'apply' || mode === 'publish';
      if (write) {
        if (!requestId || !planExecutionId) invalid('Provide a unique requestId and the original planExecutionId.');
        const plan = service.executions(runId).find(e => e.executionId === planExecutionId);
        const before = plan?.args;
        const publish = mode === 'publish';
        if (plan?.state !== 'succeeded' || plan.businessTool !== operation ||
            before?.mode !== (publish ? 'plan-publish' : 'plan') ||
            plan.result?.action !== (publish ? 'publish' : 'grant') ||
            ['edition', 'origin', 'tenantId', 'userId', 'file', 'application', 'apiId'].some(k => before[k] !== args[k]))
          invalid('A matching successful plan from this run is required.');
        args.expectedPath = publish ? before.expectedPath : plan.result.path;
        if ((expectedPath && expectedPath !== args.expectedPath) ||
            (publisherPath && publisherPath !== before.publisherPath)) invalid('Path differs from plan.');
        if (publish) args.publisherPath = before.publisherPath;
        args.confirm = plan.result.confirm;
        args.planExecutionId = planExecutionId;
        if (service.executions(runId).some(e => e.businessTool === operation &&
            e.args?.planExecutionId === planExecutionId && e.requestId !== requestId))
          invalid('This plan was used. Inspect the original execution and verify the target.');
      } else if (mode === 'plan-publish') {
        if (!publisherPath?.startsWith('/') || !expectedPath?.startsWith('/')) invalid('Specify publisherPath and expectedPath.');
        Object.assign(args, { publisherPath, expectedPath });
      } else if (expectedPath) args.expectedPath = expectedPath;
      return service.browserRun({ runId, requestId: requestId || randomUUID(), businessTool: operation,
        purpose: write ? 'execute' : 'observe', profileId: run.profileId, timeoutMs: 120000, args, code });
    }
  });
}

module.exports = { register, matches, guidance, operation };
