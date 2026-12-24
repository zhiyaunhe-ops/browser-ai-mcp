'use strict';

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');
const { DEFAULT_EDITION, productEdition, isAdvancedEdition } = require('./product-edition');
const { supportsYonbuilder } = require('./yonbuilder-specialties');
const { specialties } = require('./business-routing');
const flagship = require('./flagship-catalog');
const advanced = require('./advanced-catalog');

const MISSING_EDITION = '当前是普通网页。使用产品工具时，用新的 requestId 调用 run_begin，在 domain_tag 指定产品版本，再用新的 runId 查询。';
const invalid = message => Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' });

function editionRoute(run, yonbuilderActions = Object.keys(flagship.defaultGroups), lookupOnly = false) {
  const edition = run?.domain_tag;
  if (!edition) return { edition: null, editionRequired: true, recommendedDefault: DEFAULT_EDITION,
    productToolActions: [], next: '普通网页直接用 browser_run.web。' + MISSING_EDITION };
  if (isAdvancedEdition(edition)) return advanced.route(run, lookupOnly);
  if (supportsYonbuilder(edition)) {
    if (flagship.actionFor(run.goal || '') === 'api_release')
      return { edition: productEdition(edition), productToolActions: yonbuilderActions,
        action: 'api_release', next: require('./openapi-release').guidance };
    return { edition: productEdition(edition), productToolActions: yonbuilderActions,
      next: '用 product_tools 传本次 runId 和 action。字段入口查 fields；同一 PC 模板的多个字段用 config_sync/snapshot 一次传 select，修改先 preview 再 apply 并独立回读。' };
  }
  return { edition, productToolActions: [], next: '使用 browser_run.web 操作网页，或用 script_find 匹配已有流程。' };
}

function catalogLookup(run, actions = Object.keys(flagship.defaultGroups)) {
  const intent = run.scriptContext?.intent || run.goal;
  if (run.criteria.length) return;
  const onlyLookup = /(?:只|仅).{0,12}(?:查|列|看|发现).{0,48}(?:入口|目录|操作|参数|接口定义|必填)/.test(intent);
  const listRequest = /^(?:列出|列举)[^。；]*(?:入口|目录|入口名称|所需参数)[。？]?$/.test(intent);
  if (!onlyLookup && !listRequest) return;
  const action = run.apiOnly ? 'ncc_openapi' : isAdvancedEdition(run.domain_tag) ? advanced.actionFor(intent) :
    supportsYonbuilder(run.domain_tag) && flagship.actionFor(intent, actions);
  if (action && (isAdvancedEdition(run.domain_tag) || actions.includes(action))) {
    return { tool: 'product_tools', arguments: { runId: run.runId, action } };
  }
}

function describeAction(catalog, run, action) {
  const names = catalog.groups[action];
  const entries = names.map(operation => {
    const { description, schema } = catalog.operations.get(operation);
    return { operation, description, inputSchema: zodToJsonSchema(schema) };
  });
  const example = `product_tools(${JSON.stringify({ runId: run.runId, action })})`;
  const parameters = entries.map(({ operation, inputSchema }) =>
    `${operation}：${inputSchema.required?.length ? '必填 ' + inputSchema.required.join('、') : '无固定必填项'}`);
  return { edition: run.domain_tag, example, guidance: catalog.guidance[action],
    ...(action === 'designer' ? { scope: '离线 operation 契约', pageActions: '未观察页面。此目录没有页面已注册的 ai.* 名称及参数；仅已打开且获授权的页面才能枚举。' } : {}),
    catalogAnswer: [`只查目录的调用：${example}。此调用只传 runId 和 action，不传 operation 或 args。`, ...parameters].join('\n'),
    next: '只查入口且已找到所需操作时，直接答复。示例引用目录调用；inputSchema 描述的是具体 operation 的参数。' +
      (action === 'fields' ? '用户只问入口和必填项时引用 catalogAnswer 即可。不推断枚举的业务含义或参数值。' : ''),
    operations: entries };
}

function productCatalog(register, service, toolset) {
  const primary = flagship.create(register, service, toolset, readProductTools);
  let premium;
  register('product_tools', '先用 run_begin。只查工具目录传 {runId,action}，找到所需参数即答，不执行或 run_finish。调用当前版本的操作传 {runId,operation,args}，操作参数全部放进 args，按 editionRoute 或上一轮回执继续。不知道分组只传 runId。', z.object({
    runId: z.string().min(1),
    action: z.string().min(1).optional().describe('本次 run 的分组，见 run_begin.editionRoute。已知 operation 可省略。'),
    specialist: z.enum(Object.keys(specialties)).optional(),
    operation: z.string().optional(), args: z.record(z.unknown()).optional()
  }).strict('筛选条件及其他操作参数必须放进 args：{runId,operation,args:{...}}。'), readProductTools);

  async function readProductTools({ runId, action, specialist, operation, args }) {
    const run = service.run(runId);
    const edition = run.domain_tag;
    // Each run selects one registry. Concurrent clients never change a global "active" edition.
    const catalog = isAdvancedEdition(edition) ? (premium ??= advanced.create(service)) :
      supportsYonbuilder(edition) ? primary : undefined;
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
    return method(parsed.data, run.scriptContext?.intent || run.goal);
  }

  return { read: readProductTools, add: primary.add, expose: primary.expose,
    actions: Object.keys({ ...primary.groups, ...advanced.groups }),
    yonbuilderActions: () => Object.keys(primary.groups) };
}

module.exports = { productCatalog, catalogLookup, editionRoute };
