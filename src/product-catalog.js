'use strict';

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');
const { DEFAULT_EDITION, productEdition, isAdvancedEdition, requestedEdition } = require('./product-edition');
const { resolveDomainTag } = require('./review/review-toolkit');
const { supportsYonbuilder } = require('./yonbuilder-specialties');
const { specialties } = require('./business-routing');
const flagship = require('./flagship-catalog');
const advanced = require('./advanced-catalog');
const { apiIntent, readRoute } = require('./flagship-read');
const { readNext, suggestedRead, recoverProjection } = require('./flagship-plan');

const MISSING_EDITION = '当前是普通网页。使用产品工具时，用新的 requestId 调用 run_begin，在 domain_tag 指定产品版本，再用新的 runId 查询。';
const invalid = message => Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' });

function editionRoute(run, yonbuilderActions = Object.keys(flagship.defaultGroups), lookupOnly = false, service, view) {
  const edition = run?.domain_tag;
  if (!edition) return { edition: null, editionRequired: true, recommendedDefault: DEFAULT_EDITION,
    productToolActions: [], next: '普通网页直接用 browser_run.web。' + MISSING_EDITION };
  if (isAdvancedEdition(edition)) return advanced.route(run, lookupOnly);
  if (supportsYonbuilder(edition)) {
    if (flagship.actionFor(run.goal || '') === 'api_release')
      return { edition: productEdition(edition), productToolActions: yonbuilderActions,
        action: 'api_release', next: require('./openapi-release').guidance };
    const target = !lookupOnly && !run.criteria?.length && apiIntent(run.scriptContext?.intent || run.goal || '', view);
    if (target) return { edition: productEdition(edition), productToolActions: yonbuilderActions,
      ...readRoute(run, target, service) };
    return { edition: productEdition(edition), productToolActions: yonbuilderActions,
      next: '用 product_tools 传本次 runId 和 action。本地配置查 config_ide（以返回分组为准）；字段入口查 fields；同一 PC 模板的多个字段用 config_sync/snapshot 一次传 select，修改先 preview 再 apply 并独立回读。' };
  }
  return { edition, productToolActions: [], next: '使用 browser_run.web 操作网页，或用 script_find 匹配已有流程。' };
}

function catalogLookup(run, actions = Object.keys(flagship.defaultGroups)) {
  const intent = run.scriptContext?.intent || run.goal;
  if (run.criteria.length) return;
  if (run.accountProfileId && supportsYonbuilder(run.domain_tag) && apiIntent(intent)?.mode === 'read') return;
  const onlyLookup = /(?:只|仅).{0,12}(?:查|列|看|发现).{0,48}(?:入口|目录|操作|参数|接口定义|必填)/.test(intent);
  const listRequest = /^(?:列出|列举)[^。；]*(?:入口|目录|入口名称|所需参数)[。？]?$/.test(intent);
  if (!onlyLookup && !listRequest) return;
  const action = run.apiOnly ? 'ncc_openapi' : isAdvancedEdition(run.domain_tag) ? advanced.actionFor(intent) :
    supportsYonbuilder(run.domain_tag) && flagship.actionFor(intent, actions);
  if (action && (isAdvancedEdition(run.domain_tag) || actions.includes(action))) {
    return { tool: 'product_tools', arguments: { runId: run.runId, action } };
  }
}

function describeOperations(catalog, names) {
  return names.map(operation => {
    const { description, schema } = catalog.operations.get(operation);
    return { operation, description, inputSchema: zodToJsonSchema(schema) };
  });
}

function describeAction(catalog, run, action) {
  const entries = describeOperations(catalog, catalog.groups[action]);
  const example = `product_tools(${JSON.stringify({ runId: run.runId, action })})`;
  const parameters = entries.map(({ operation, inputSchema }) =>
    `${operation}：${inputSchema.required?.length ? '必填 ' + inputSchema.required.join('、') : '无固定必填项'}`);
  return { edition: run.domain_tag, example,
    next: '只查入口且已找到所需操作时，直接答复，引用 example 中的 runId，无需 run_finish 或 run_get。inputSchema 是具体操作的参数。' +
      (action === 'fields' ? '只问入口和必填项时引用 catalogAnswer，不推断枚举含义。' : ''),
    guidance: catalog.guidance[action],
    ...(action === 'designer' ? { scope: '离线 operation 契约', pageActions: '未观察页面。此目录没有页面已注册的 ai.* 名称及参数；仅已打开且获授权的页面才能枚举。' } : {}),
    catalogAnswer: [`只查目录：${example}。不传 operation 或 args。`, ...parameters].join('\n'),
    operations: entries };
}

function productCatalog(register, service, toolset) {
  const primary = flagship.create(register, service, toolset, readProductTools);
  let premium;
  function registry(edition) {
    if (isAdvancedEdition(edition)) return premium ??= advanced.create(service);
    if (supportsYonbuilder(edition)) return primary;
  }

  function resolve({ goal = '', action, operation, domain_tag, url }) {
    const edition = url ? resolveDomainTag({ url, domain_tag, goal }) :
      productEdition(domain_tag ?? requestedEdition(goal.replace(/^(?:只|仅)(?=查)/, '')) ?? DEFAULT_EDITION);
    const catalog = registry(edition);
    if (!catalog) throw invalid('请指定产品版本：旗舰版或高级版。');
    const groups = isAdvancedEdition(edition) && advanced.apiOnly(goal) ? advanced.apiGroups : catalog.groups;
    const actions = Object.keys(groups);
    if (!action) {
      action = actions.find(key => groups[key].includes(operation ?? goal));
      if (action) operation ??= goal;
      else if (!operation && goal) {
        action = Object.hasOwn(groups, goal) ? goal :
          isAdvancedEdition(edition) ? advanced.actionFor(goal) : flagship.actionFor(goal, actions);
      }
    }
    if (!action && !operation) return { edition, groups };
    if (!Object.hasOwn(groups, action) || (operation && !groups[action].includes(operation))) {
      throw invalid('操作或分组不属于当前目录。可用分组：' + actions.join(', '));
    }
    return { edition, catalog, action, operation, names: operation ? [operation] : groups[action] };
  }

  const term = z.string().trim().min(1);
  const domain_tag = term.optional().describe('默认旗舰版；高级版填高级版。');
  if (toolset === 'query-direct') {
    require('./catalog-signatures').registerSignatures(register, resolve, term, domain_tag);
  } else {
    register('product_query', '只查工具名和参数，例如 product_query({goal:"模板批量回读"})。按 action 分组或 operation 查单项。查已授权路径、接口定义或实际数据请用 run_begin。', z.object({
      goal: term.optional().describe('业务词，例如“模板批量回读”。'), action: term.optional(), operation: term.optional(),
      domain_tag, url: z.string().url().optional()
    }).strict('只查工具请传 {goal:"业务词"}，不用 query 或 runId。查授权或业务用 run_begin。'), args => {
      const { edition, catalog, action, operation, names, groups } = resolve(args);
      if (!action) return { edition, actions: Object.keys(groups),
        next: '这是操作分组。只查工具时传 action；查询实际授权、接口参数或业务数据用 run_begin。' };
      const selection = { domain_tag: edition, action, operation };
      return { edition, action, example: `product_query(${JSON.stringify(selection)})`,
        next: action === 'flagship_openapi'
          ? '这是工具目录，不是当前账号的授权。用 run_begin 传原问题和已指定的 browserRole，查路径用 apiLookup:"catalog"，核对请求用 apiLookup:"definition"，查数用 apiRead:{select:["code","name"],limit:1}。'
          : '按 operations 的 inputSchema 回答入口和参数。仅查工具到此结束，不用 run_begin 或 run_finish。',
        operations: describeOperations(catalog, names) };
    });
  }

  if (toolset === 'all' || toolset === 'execution') register('product_tools', '已有 run 的操作目录与业务调用。分组传 {runId,action}，执行传 {runId,operation,args}，操作参数全部放进 args。', z.object({
    runId: z.string().min(1),
    action: z.string().min(1).optional().describe('本次 run 的分组，见 run_begin.editionRoute。已知 operation 可省略。'),
    specialist: z.enum(Object.keys(specialties)).optional(),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }).strict('筛选条件及其他操作参数必须放进 args：{runId,operation,args:{...}}。'), readProductTools);

  async function readProductTools({ runId, action, specialist, operation, args }) {
    const run = service.run(runId);
    const edition = run.domain_tag;
    // Each run selects one registry. Concurrent clients never change a global "active" edition.
    const catalog = registry(edition);
    const groups = run.apiOnly ? advanced.apiGroups : catalog?.groups ?? {};
    const availableActions = Object.keys(groups);
    const lookup = operation === undefined && args === undefined;
    if (lookup && !action) {
      if (catalog) return catalog.overview(run, specialist);
      return { edition, ...(!edition ? { editionRequired: true, message: MISSING_EDITION } : {}),
        actions: [], operations: [], next: 'script_find' };
    }
    if (specialist) throw invalid('Use specialist alone.');
    if (!action && operation) {
      const owners = availableActions.filter(a => groups[a].includes(operation));
      if (owners.length === 1) action = owners[0];
    }
    if (!Object.hasOwn(groups, action)) {
      if (!lookup) throw invalid(!edition ? MISSING_EDITION : 'Operation outside the selected run, edition or action.');
      if (!Object.hasOwn(primary.groups, action) && !Object.hasOwn(advanced.groups, action)) {
        throw invalid('Unknown action' + (availableActions.length ? '; available for this edition: ' + availableActions.join(', ') : '.'));
      }
      return { edition, operations: [], ...(!edition ? { editionRequired: true, message: MISSING_EDITION } : {}),
        ...(availableActions.length ? { availableActions, next: 'product_tools' } : { next: 'script_find' }) };
    }
    if (lookup) return describeAction(catalog, run, action);
    if (!groups[action].includes(operation) || args?.runId !== undefined && args.runId !== runId) {
      throw invalid('Operation outside the selected run, edition or action.');
    }
    const { schema, method } = catalog.operations.get(operation);
    const cleanedArgs = { ...args };
    if (cleanedArgs.operation === operation) delete cleanedArgs.operation;
    const parsed = schema.safeParse(schema.shape.runId ? { ...cleanedArgs, runId } : cleanedArgs);
    if (!parsed.success) throw invalid(parsed.error.message);
    const result = await method(parsed.data, run.scriptContext?.intent || run.goal);
    const intent = action === 'flagship_openapi' && !run.criteria.length && !run.lastWriteSequence &&
      apiIntent(run.scriptContext?.intent || run.goal);
    if (intent?.mode === 'read' && ['flagship_api_describe', 'flagship_api_read', 'flagship_api_query', 'flagship_api_batch'].includes(operation)) {
      if (operation === 'flagship_api_describe' && intent.stage === 'rows' && (!result.state || result.state === 'succeeded')) {
        const answer = result.result ?? result;
        const chosen = answer.definitions && readRoute(run, intent, service).api;
        const def = answer.definitions ? answer.definitions.find(d => d.apiId === chosen?.apiId) : answer;
        const nextCall = suggestedRead(runId, intent.subject, def);
        if (nextCall) return { ...result, nextCall, next: '这是接口定义。核对编码、条件和字段，取数可直接用 nextCall；显式补查只用已确认的对象全名。' };
        return { ...result, next: '这只是接口定义。要取数，用 product_tools({runId,operation:"flagship_api_read",args:{apiId,select,where,limit}})；按定义填写原始字段名，不要猜 data 层级。' };
      }
      if (operation === 'flagship_api_query' && result.state === 'failed' && result.error?.code === 'NCC_API_FIELD_NOT_FOUND') {
        const nextCall = recoverProjection(runId, intent.subject, cleanedArgs);
        if (nextCall) return { ...result, nextCall, next: '接口未返回全部字段。保持原对象和条件，核对 nextCall 后按字段读取；不要逐个猜字段重试。' };
      }
      return { ...result, next: readNext(result) };
    }
    return result;
  }

  return { read: readProductTools, add: primary.add, expose: primary.expose, snapshot: primary.snapshot,
    actions: Object.keys({ ...primary.groups, ...advanced.groups }),
    yonbuilderActions: () => Object.keys(primary.groups) };
}

module.exports = { productCatalog, catalogLookup, editionRoute };
