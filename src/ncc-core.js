'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { z } = require('zod');
const { clientEnv } = require('./client-context');

const nccScriptPath = path.join(__dirname, '..', 'scripts', 'ncc-core.mjs');
const sessionScript = path.join(__dirname, '..', 'scripts', 'ncc-session.mjs');
const fxScript = path.join(__dirname, '..', 'scripts', 'ncc-fx.mjs');

// Strict allowlist of verified read-only NC Cloud .do endpoints. Any endpoint
// outside this set MUST run with mode: "write" (purpose: "execute") so it
// advances lastWriteSequence and never mints an unverified observationId.
const VERIFIED_READ_ENDPOINTS = new Set([
  '/nccloud/platform/appregister/searchmenuitem.do',
  '/nccloud/platform/appregister/queryworkbench.do',
  '/nccloud/platform/appregister/querymenuitemstree.do',
  '/nccloud/platform/appregister/queryappcontext.do',
  '/nccloud/platform/appregister/queryallbtns.do',
  '/nccloud/platform/template/getTemplatesOfPage.do',
  '/nccloud/platform/template/getAllRoleUserAndResp.do',
  '/nccloud/platform/templet/querytempletpro.do',
  '/nccloud/platform/templet/queryallarea.do',
  '/nccloud/platform/templet/querypage.do',
  '/nccloud/platform/templet/searchmeta.do',
  '/nccloud/fip/generate/getAccoutingBookByPkOrg.do',
  '/nccloud/fip/systempara/query.do',
  '/nccloud/fip/transtemplate/refresh.do',
  '/nccloud/fip/transtemplate/qryfactorinfo.do',
  '/nccloud/fip/docview/querydoc.do',
  '/nccloud/gl/voucher/getInit.do',
  '/nccloud/gl/voucher/queryAccountingBook.do',
  '/nccloud/gl/voucher/queryAllCurrtype.do',
  '/nccloud/fa/facard/querylist.do',
  '/nccloud/fa/fabase/category/querytree.do',
  '/nccloud/fa/fabase/category/query.do',
  '/nccloud/fa/fabase/category/querystandard.do',
  '/nccloud/fa/fabase/depmethod/query.do',
  '/nccloud/fa/fabase/status/query.do',
  '/nccloud/fa/fabase/increasemethod/query.do',
  '/nccloud/arap/payablebill/querygridbyids.do',
  '/nccloud/arap/payablebill/queryscheme.do',
  '/nccloud/arap/recbill/query.do',
  '/nccloud/arap/recbill/querygridbypks.do',
  '/nccloud/arap/paybill/queryscheme.do',
  '/nccloud/uapbd/org/BusinessUnitTreeRef.do',
  '/nccloud/uapbd/org/FinanceOrgTreeRef.do',
  '/nccloud/uapbd/accbook/querypage.do',
  '/nccloud/uapbd/userdefitem/userderitemLoadTreeData.do',
  '/nccloud/uapbd/customer/querycustomer.do',
  '/nccloud/uapbd/supplier/querypage.do',
  '/nccloud/uapbd/bankacc/queryGridData.do',
  '/nccloud/uapbd/bankacc/queryCardData.do',
  '/nccloud/uapbd/bankacc/querycurrorg.do',
  '/nccloud/baseapp/dept/treeQuery.do',
  '/nccloud/baseapp/dept/cardquery.do',
  '/nccloud/uapbd/psndoc/ListPsndocAction.do',
  '/nccloud/baseapp/psndoc/querypage.do',
  '/nccloud/baseapp/psndoc/query.do',
  '/nccloud/baseapp/psndoc/treeQuery.do',
  '/nccloud/uapbd/account/ListAccountQuickAssistAction.do',
  '/nccloud/uapbd/account/LoadAccAssItemsAction.do',
  '/nccloud/uapbd/account/ListAssignAccountAction.do',
  '/nccloud/riamm/defdoclist/query.do',
  '/nccloud/baseapp/defdoc/query.do',
  '/nccloud/baseapp/defdoc/cardquery.do',
  '/nccloud/baseapp/defdoc/treeQuery.do',
  '/nccloud/uapbd/inoutbusiclass/InoutbusiclassTreeAction.do',
  '/nccloud/uapbd/costcenter/loadtreedata.do',
  '/nccloud/uapbd/costcenter/loadcarddata.do',
  '/nccloud/uapbd/costcentergrp/querylist.do'
]);

const MASTER_ARCHIVE_NAMES = [
  'customer', 'supplier', 'bankacc', 'dept_tree', 'dept_card', 'psndoc',
  'account', 'accass_items', 'defdoc_list', 'defdoc', 'inoutbusiclass', 'costcenter'
];

function nccModuleUrl() {
  const hash = createHash('sha256').update(fs.readFileSync(nccScriptPath)).digest('hex').slice(0, 16);
  return `${pathToFileURL(nccScriptPath).href}?revision=${hash}`;
}

function filterReadback(service, run, execution, result) {
  if (!run.lastWriteSequence || !execution.observationId) return;
  const rounds = service.executions(run.runId);
  const query = rounds.find(e => e.sequence === run.lastWriteSequence);
  if (query?.businessTool !== 'ncc_query' || !query.result?.ok) return;
  const observed = rounds.find(e => e.executionId === execution.executionId);
  const afterQuery = observed.sequence > query.sequence;
  const samePage = observed.pageLabel === query.pageLabel && result.nodeKey === query.args.nodeKey;
  const filtersMatch = Object.entries(query.args.fields).every(([key, value]) => {
    const matches = result.searchFields?.filter(f => f.key === key);
    return matches?.length === 1 && matches[0].value === value;
  });
  const totalMatches = Number.isInteger(result.total) && result.total === query.result.total;
  const filterReadback = { queryExecutionId: query.executionId, afterQuery, samePage, filtersMatch, totalMatches };
  if (!afterQuery || !samePage || !filtersMatch || !totalMatches) {
    return { filterReadback, next: '回读时序、页面、条件或总数与筛选轮次不一致，不能当作该轮结果。先核对当前页，不重放。' };
  }
  const verification = run.criteria.map(({ id }) => ({ criterionId: id, observationId: execution.observationId }));
  if (verification.length && service.criterionReadbacks(run, verification).every(r => r.afterLastWrite && r.matchesExpected)) {
    return { filterReadback, next: '已匹配登记条件。再核对 tables[].sampleRows 和任务要求；全部符合才用下列引用完成验收。',
      finishExample: { tool: 'run_finish', arguments: { runId: run.runId, outcome: 'succeeded', verification } } };
  }
  if (verification.length) return { filterReadback,
    next: '筛选条件与总数已回读，仍有登记条件未在本轮满足。请用 run_get 查看验收进度。' };
  return { filterReadback };
}

// These are suggestions, not automatic actions. A session or list query with
// an uncertain result must never lead to another submit.
function pageGuidance(service, run, businessTool, pageLabel, execution, result) {
  if (!result?.ok) return;
  const { runId } = run;
  const { executionId } = execution;
  const call = (operation, args) => ({ tool: 'product_tools', arguments: { runId, operation,
    args: { ...(pageLabel ? { pageLabel } : {}), ...args } } });
  switch (businessTool) {
    case 'ncc_session':
    case 'ncc_session_check':
      return { next: '需要打开菜单时，将 menu 替换为完整菜单名。',
        nextCall: call('ncc_open_menu', { requestId: 'menu-' + executionId, menu: '<菜单全名>' }) };
    case 'ncc_open_menu':
      return { next: '按 nextCall 读取当前页，不传 nodeKey 或框架路径。', nextCall: call('ncc_inspect', {}) };
    case 'ncc_query':
      return { next: '独立回读筛选条件、总条数和命中行，引用回读的 executionId。',
        nextCall: call('ncc_inspect', { maxRows: 5 }) };
    case 'ncc_inspect': {
      const readback = filterReadback(service, run, execution, result);
      if (readback?.next) return readback;
      const keys = result.searchFields?.filter(field => field.textFilter).map(field => field.key);
      const read = '条件看 result.searchFields，总数看 result.total，命中行看 result.tables[].sampleRows。已核对就引用本轮 executionId 答复。';
      if (!result.nodeKey || !keys?.length) return { ...readback, next: read };
      return { ...readback, next: read + '仅需改变筛选时，fields 传目标键值对；可填文本键：' + keys.join('、') + '。空串清除。',
        filterExample: call('ncc_query', { requestId: 'filter-' + executionId, nodeKey: result.nodeKey,
          fields: { '<key>': '<文本>' } }) };
    }
  }
}

async function runNccOperation(service, { runId, requestId, pageLabel, timeoutMs = 30000, hydrateFullResult = false }, businessTool, fnName, purpose, input, scriptPath = nccScriptPath) {
  const run = service.run(runId);
  const resolvedRequestId = requestId || `auto-${businessTool}-${randomUUID().slice(0, 8)}`;
  const hash = createHash('sha256').update(fs.readFileSync(scriptPath)).digest('hex').slice(0, 16);
  const modUrl = `${pathToFileURL(scriptPath).href}?revision=${hash}`;
  const code = `const ncc = await import(${JSON.stringify(modUrl)});\nreturn await ncc.${fnName}(page, input, ui);`;
  let execution = await service.browserRun({
    runId,
    requestId: resolvedRequestId,
    pageLabel,
    purpose,
    businessTool,
    ...(scriptPath === sessionScript ? { memo: false } : {}),
    domain_tag: run.domain_tag,
    args: { ...input, runUrl: run.url },
    timeoutMs,
    code
  });
  const deadline = Date.now() + timeoutMs + 2000;
  while (execution && ['queued', 'running'].includes(execution.state) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const snapshot = await service.get({ runId, executionId: execution.executionId, limit: 1 });
    execution = snapshot.executions[0] || execution;
  }
  let result = execution.result;
  if (hydrateFullResult && execution.state === 'succeeded' && result?.truncated === true) {
    const stored = service.store?.get?.('execution', execution.executionId);
    if (stored && stored.result !== undefined && stored.result?.truncated !== true) {
      result = stored.result;
    } else if (execution.resultArtifact && fs.existsSync(execution.resultArtifact)) {
      try {
        const artifact = JSON.parse(fs.readFileSync(execution.resultArtifact, 'utf8'));
        if (artifact && artifact.result !== undefined) result = artifact.result;
      } catch { /* keep truncated result if artifact unreadable */ }
    }
  }
  return {
    executionId: execution.executionId,
    state: execution.state,
    ...(execution.observationId ? { observationId: execution.observationId } : {}),
    ...(execution.state === 'succeeded' ? { result } : { error: execution.error }),
    ...(execution.state === 'succeeded' ? pageGuidance(service, run, businessTool, pageLabel, execution, result) : {}),
    ...(execution.recovery ? { recovery: execution.recovery } : {})
  };
}

function registerNccCore(operations, service) {
  const text = z.string().trim().min(1);
  const readBase = {
    runId: text,
    requestId: text.optional(),
    pageLabel: text.optional(),
    timeoutMs: z.number().int().min(1000).max(120000).optional()
  };
  const writeBase = {
    runId: text,
    requestId: text,
    pageLabel: text.optional(),
    timeoutMs: z.number().int().min(1000).max(120000).optional()
  };

  function add(name, description, shape, method) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
  }

  function uatSession(request, signIn) {
    let file;
    try { file = JSON.parse(clientEnv().BROWSER_AI_CLI_LOGIN_BINDING || '{}').file; }
    catch { throw Object.assign(new Error('Cannot read the Advanced UAT binding.'), { code: 'BROWSER_BINDING_INVALID' }); }
    if (!file) throw Object.assign(new Error('Advanced UAT has no bound environment file.'), { code: 'BROWSER_BINDING_INVALID' });
    return runNccOperation(service, request, signIn ? 'ncc_session' : 'ncc_session_check',
      signIn ? 'openUat' : 'checkUat', signIn ? 'execute' : 'observe', { file }, sessionScript);
  }

  add('ncc_session', '进入已绑定的高级版 UAT，核对工作台用户和账套。只在匹配的登录表单提交一次；不传凭据。状态不明只用 ncc_session_check。',
    writeBase, request => uatSession(request, true));
  add('ncc_session_check', '只核对已绑定高级版 UAT 的工作台、用户和账套，不提交登录。以 result.ok 和 state 为准。',
    readBase, request => uatSession(request, false));
  add('ncc_open_menu', '在工作台输入完整菜单名，点击唯一匹配项，核实活动页签、节点和业务页标题。没有同名标题时传页面唯一可见标记 marker（CSS）。',
    { ...writeBase, menu: text, marker: text.optional() },
    ({ menu, marker, ...request }) => runNccOperation(service, request, 'ncc_open_menu', 'openMenu', 'execute', { menu, marker }));
  add('ncc_query', '高级版 WUI 列表：按 ncc_inspect 回读的 nodeKey 和 searchFields.key 填写文本查询条件，点击查询并核对新提示和分页总数。空字符串清空条件。用 ncc_inspect 独立回读。',
    { ...writeBase, nodeKey: text, fields: z.record(z.string().regex(/^[\w.-]+$/), z.string())
      .refine(fields => Object.keys(fields).length > 0, 'At least one text filter is required.') },
    ({ nodeKey, fields, ...request }) => runNccOperation(service, request, 'ncc_query', 'queryList', 'execute', { nodeKey, fields }));

  add('ncc_fx_query', '在高级版网页查询应付 ap 或应收 ar 的汇兑损益记录。传财务组织编码、单据查询日期区间及汇总或明细。仅查看组织本币，不计算、取消或更改损益。用 ncc_fx_read 核验本轮结果。',
    { ...writeBase, side: z.enum(['ap', 'ar']), view: z.enum(['summary', 'detail']),
      organization: text, from: z.string().date(), through: z.string().date(),
      maxRows: z.number().int().min(1).max(20).optional() },
    ({ runId, requestId, pageLabel, timeoutMs = 60000, ...input }) => {
      if (input.from > input.through) throw Object.assign(new Error('开始日期不能晚于结束日期。'), { code: 'INVALID_ARGUMENT' });
      return runNccOperation(service, { runId, requestId, pageLabel, timeoutMs },
        'ncc_fx_query', 'queryFx', 'execute', input, fxScript);
    });
  add('ncc_fx_read', '传同一 run 的 ncc_fx_query executionId 回读汇兑损益页。复核组织、日期、查询模式和原请求，已切换页面或结果时不沿用旧值。',
    { runId: text, requestId: text.optional(), executionId: text },
    ({ runId, requestId, executionId }) => {
      const prior = service.executions(runId).find(e => e.executionId === executionId);
      if (prior?.businessTool !== 'ncc_fx_query' || prior.state !== 'succeeded' || !prior.result?.verified || !prior.result.queryStamp) {
        throw Object.assign(new Error('需要本次任务中已确认的汇兑查询轮次。'), { code: 'INVALID_ARGUMENT' });
      }
      return runNccOperation(service, { runId, requestId, pageLabel: prior.pageLabel }, 'ncc_fx_read', 'readFx', 'observe',
        { ...prior.args, queryStamp: prior.result.queryStamp, confirmedEmpty: prior.result.total === 0 }, fxScript);
    });

  add('ncc_search_node',
    '高级版免点菜单搜索工作台节点（直调 searchmenuitem.do，英文界面或无命中时自动回退 queryworkbench.do 与双语节点别名），返回匹配的 appcode、pagecode 和节点名。',
    {
      ...readBase,
      keyword: text,
      limit: z.number().int().min(1).max(50).optional(),
      target: z.enum(['auto', 'frame', 'top']).optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, ...input }) =>
      runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_search_node', 'searchNode', 'observe', input));

  add('ncc_open',
    '高级版直达节点：传 appcode（可配 pagecode）或唯一 keyword。门户使用授权菜单，直连工作台使用注册路由；核对实际活动节点及业务框架。会话过期时停止。',
    {
      ...readBase,
      appcode: text.optional(),
      pagecode: text.optional(),
      keyword: text.optional(),
      relPath: text.optional(),
      marker: text.optional(),
      requireAjax: z.boolean().optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, ...input }) => {
      if (!input.appcode && !input.keyword) {
        throw Object.assign(new Error('Either appcode or keyword is required for ncc_open.'), { code: 'INVALID_ARGUMENT' });
      }
      return runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_open', 'openNode', 'observe', input);
    });

  add('ncc_ajax',
    '高级版加密接口直通车：通过页面同源 nc-lightapp-front.ajax 调用 /nccloud/.../*.do（自动处理加密与认证，并在会话失效时快速失败）。默认 mode:"write"（execute，推进写序号，须传 requestId）；仅已列入只读白名单的查询接口允许 mode:"read"（observe，返回 observationId）。',
    {
      ...writeBase,
      url: z.string().regex(/^\/nccloud\/[\w./-]+\.do$/, 'url must be a same-origin /nccloud/.../*.do path'),
      data: z.record(z.unknown()).optional(),
      mode: z.enum(['read', 'write']).default('write'),
      method: z.enum(['POST', 'GET']).default('POST'),
      target: z.enum(['auto', 'frame', 'top']).default('auto'),
      sysAppcode: text.optional(),
      pick: z.array(text).max(30).optional(),
      maxChars: z.number().int().min(500).max(32000).optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, mode, ...input }) => {
      if (mode === 'read' && !VERIFIED_READ_ENDPOINTS.has(input.url)) {
        throw Object.assign(
          new Error(`Endpoint ${input.url} is not in the verified read-only allowlist; pass mode: "write" (purpose: execute) or use a dedicated read-only operation.`),
          { code: 'INVALID_ARGUMENT' }
        );
      }
      const purpose = mode === 'read' ? 'observe' : 'execute';
      return runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_ajax', 'callAjax', purpose, input);
    });

  add('ncc_inspect',
    '独立回读当前页。按 nodeKey 和 searchFields 中 textFilter 为真的 key 筛选。total 是总条数，tables[].sampleRows 已含行数据，maxRows 控制样本行数。另含 iframe、会话状态、按钮、弹窗与提示。',
    {
      ...readBase,
      maxRows: z.number().int().min(1).max(50).optional(),
      maxButtons: z.number().int().min(1).max(80).optional(),
      frameSelector: text.optional(),
      waitReady: z.boolean().optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, ...input }) =>
      runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_inspect', 'inspectPage', 'observe', input));

  add('ncc_gl_opening_totals',
    '高级版总账期初零选择器回读：自动打开总账期初并直调 /nccloud/gl/voucher/getInit.do，按末级科目精确到分汇总借贷累计与差额（缺失金额字段时报错）。',
    {
      ...readBase,
      bookId: text,
      year: z.union([z.string().regex(/^\d{4}$/), z.number().int().min(1900).max(2999)]),
      period: z.union([z.string().regex(/^(?:0?[1-9]|1[0-2])$/), z.number().int().min(1).max(12)]),
      currencyId: text,
      expectedDifference: z.union([z.number(), z.string()]).optional(),
      includeStopped: z.boolean().optional(),
      autoOpen: z.boolean().optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, ...input }) =>
      runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_gl_opening_totals', 'glOpeningTotals', 'observe', input));

  add('ncc_fa_cards_summary',
    '高级版固定资产卡片零选择器回读：分页直调 /nccloud/fa/facard/querylist.do（避开 billtype 陷阱），严格校验响应结构、总条数与分页完整性，精确汇总原值/累折/净值与唯一编码数。',
    {
      ...readBase,
      pkOrg: text,
      pkAccbook: text.optional(),
      pagecode: text.optional(),
      appcode: text.optional(),
      oid: text.optional(),
      templateId: text.optional(),
      pageSize: z.number().int().min(1).max(1000).optional(),
      maxPages: z.number().int().min(1).max(20).optional(),
      expectedCount: z.number().int().nonnegative().optional(),
      expectedOriginSum: z.union([z.number(), z.string()]).optional(),
      autoOpen: z.boolean().optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, ...input }) =>
      runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_fa_cards_summary', 'faCardsSummary', 'observe', input));

  add('ncc_arap_opening_summary',
    '高级版 AR/AP/期初付款单/期初收款单零选择器回读：自动免菜单打开对应期初列表节点，支持 NC Cloud 分体表格与 React Fiber 直读，校验模块路径与可选组织条件，直接解析总条数、表头、合计行与样本行。',
    {
      ...readBase,
      side: z.enum(['ap', 'ar', 'pay', 'rec']),
      appcode: text.optional(),
      pagecode: text.optional(),
      autoOpen: z.boolean().optional(),
      expectedOrg: text.optional(),
      expectedCount: z.number().int().nonnegative().optional(),
      expectedLocalSum: z.union([z.number(), z.string()]).optional(),
      maxSampleRows: z.number().int().min(1).max(30).optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, ...input }) =>
      runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_arap_opening_summary', 'arapOpeningSummary', 'observe', input));

  add('ncc_master_query',
    '高级版基础数据只读直查（无需 OpenAPI 密钥）：复用浏览器登录态调用已验证的同源只读 .do 接口，支持客户、供应商、银行账户、部门、人员、会计科目、辅助核算项、自定义档案、收支项目和成本中心。严格校验响应结构与分页完整性。',
    {
      ...readBase,
      archive: z.enum(MASTER_ARCHIVE_NAMES),
      pkOrg: text.optional(),
      pkDept: text.optional(),
      pkAccchart: text.optional(),
      pkDefdoclist: text.optional(),
      nodetype: z.enum(['org', 'group']).optional(),
      enablestate: text.optional(),
      includeDisabled: z.boolean().optional(),
      oid: text.optional(),
      appcode: text.optional(),
      pagecode: text.optional(),
      autoOpen: z.boolean().optional(),
      target: z.enum(['auto', 'frame', 'top']).optional(),
      keyword: text.optional(),
      codes: z.array(text).max(200).optional(),
      pageSize: z.number().int().min(1).max(2000).optional(),
      maxPages: z.number().int().min(1).max(20).optional(),
      maxReturnRows: z.number().int().min(1).max(200).optional(),
      extraData: z.record(z.unknown()).optional()
    },
    ({ runId, requestId, pageLabel, timeoutMs, ...input }) => {
      const requiredByArchive = {
        bankacc: ['pkOrg'],
        dept_tree: ['pkOrg'],
        dept_card: ['pkDept'],
        account: ['pkAccchart'],
        defdoc: ['pkDefdoclist'],
        costcenter: ['pkOrg']
      };
      for (const field of requiredByArchive[input.archive] || []) {
        if (!input[field]) {
          throw Object.assign(new Error(`${field} is required for archive "${input.archive}".`), { code: 'INVALID_ARGUMENT' });
        }
      }
      return runNccOperation(service, { runId, requestId, pageLabel, timeoutMs }, 'ncc_master_query', 'masterQuery', 'observe', input);
    });
}

module.exports = { registerNccCore, runNccOperation, VERIFIED_READ_ENDPOINTS, MASTER_ARCHIVE_NAMES };
