'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

function fakePage(native) {
  const calls = [];
  return { calls, async url() { return 'https://global.yonyoucloud.com/'; },
    async fill(selector, value) { calls.push({ method: 'fill', selector, value }); },
    async evaluate(fn, arg) {
      calls.push({ method: 'evaluate', name: fn.name });
      if (fn.name === 'nodeCodes') return ['GZTTMP011'];
      if (fn.name === 'openNativeNode') return native;
      if (fn.name === 'rendered') return true;
      if (typeof arg === 'string') return 1;
      // ready and independent active-tab observation.
      return true;
    } };
}

test('opening a workbench node prefers the request and verifies the active tab', async () => {
  const { openNode } = await import('../scripts/asp-workbench.mjs');
  const page = fakePage({ request: { method: 'GET', path: '/service', httpStatus: 200 } });
  const result = await openNode({}, page, { nodeName: 'UI模板' });
  assert.equal(result.status, 'opened');
  assert.equal(result.transport, 'api');
  assert.equal(result.rendered, true);
  assert.equal(page.calls.some(call => call.method === 'fill'), false);
});

test('opening a workbench node falls back to search when the request fails', async () => {
  const { openNode } = await import('../scripts/asp-workbench.mjs');
  const page = fakePage({ fallbackReason: 'service_request_failed' });
  const result = await openNode({}, page, { nodeName: 'UI模板' });
  assert.equal(result.status, 'opened');
  assert.equal(result.transport, 'ui');
  assert.equal(result.fallbackReason, 'service_request_failed');
  assert.ok(page.calls.some(call => call.method === 'fill' && call.value === 'UI模板'));
});

function queryPage(native) {
  const calls = [];
  return { calls, async url() { return 'https://global.yonyoucloud.com/'; },
    async fill(selector, value) { calls.push({ method: 'fill', selector, value }); },
    async evaluate(fn, arg) {
      calls.push({ method: 'evaluate', name: fn.name, arg });
      if (fn.name === 'nodeCodes') return ['GZTTMP011'];
      if (fn.name === 'openNativeNode') return { request: { method: 'GET', httpStatus: 200 } };
      if (fn.name === 'queryNativeTemplates') return native;
      if (fn.name === 'documentNodes') return arg.openPosition === undefined
        ? [{ documentName: '报销单', documentPath: ['费用', '报销单'], position: '0-1' }] : true;
      if (fn.name === 'templateListState') return { pageType: '列表' };
      if (fn.name === 'readTemplateTable') return { rows: [{ templateId: '1', templateName: '通用' }],
        matchCount: null, scannedRows: 1, truncated: true };
      return true;
    } };
}

test('template query returns request results with the supplied filters', async () => {
  const { queryTemplates } = await import('../scripts/asp-workbench.mjs');
  const page = queryPage({ status: 'queried', rows: [{ templateId: '1', templateName: '通用' }],
    matchCount: 1, scannedRows: 1, truncated: false });
  const result = await queryTemplates({}, page, { documentName: '报销单', templateName: '通用' });
  assert.equal(result.transport, 'api');
  assert.equal(result.matchCount, 1);
  assert.equal(page.calls.find(call => call.name === 'queryNativeTemplates').arg.templateName, '通用');
  assert.equal(page.calls.some(call => call.method === 'fill'), false);
});

test('template query falls back to the UI and reports incomplete visible rows', async () => {
  const { queryTemplates } = await import('../scripts/asp-workbench.mjs');
  const page = queryPage({ fallbackReason: 'template_list_request_failed' });
  const result = await queryTemplates({}, page, { documentName: '报销单' });
  assert.equal(result.status, 'queried');
  assert.equal(result.transport, 'ui');
  assert.equal(result.fallbackReason, 'template_list_request_failed');
  assert.equal(result.matchCount, null);
  assert.equal(result.truncated, true);
  assert.ok(page.calls.some(call => call.method === 'fill' && call.value === '报销单'));
});

test('ready accepts hash routes on the workbench origin without forcing reload', async () => {
  const { openNode } = await import('../scripts/asp-workbench.mjs');
  let gotoCalls = 0;
  const page = {
    calls: [],
    async url() { return 'https://global.yonyoucloud.com/#/index'; },
    async goto() { gotoCalls++; },
    async fill() {},
    async evaluate(fn) {
      if (fn.name === 'nodeCodes') return ['GZTTMP011'];
      if (fn.name === 'openNativeNode') return { request: { method: 'GET', httpStatus: 200 } };
      return true;
    },
  };
  const result = await openNode({}, page, { nodeName: 'UI Template' });
  assert.equal(result.status, 'opened');
  assert.equal(result.nodeCode, 'GZTTMP011');
  assert.equal(gotoCalls, 0);
});

test('ready navigates back to workbench when page is currently on a designer subpath', async () => {
  const { openNode, isWorkbenchRoute } = await import('../scripts/asp-workbench.mjs');
  assert.equal(isWorkbenchRoute('https://global.yonyoucloud.com/'), true);
  assert.equal(isWorkbenchRoute('https://global.yonyoucloud.com/#/index'), true);
  assert.equal(isWorkbenchRoute('https://global.yonyoucloud.com/iuap-yonbuilder-designer/ucf-wh/designer/apps/quickdev/index.html#/onepage/design/x/PT1/ysmdd'), false);
  let gotoUrl = null;
  const page = {
    async url() { return 'https://global.yonyoucloud.com/iuap-yonbuilder-designer/ucf-wh/designer/apps/quickdev/index.html#/onepage/design/x/PT1/ysmdd'; },
    async goto(u) { gotoUrl = u; },
    async fill() {},
    async evaluate(fn) {
      if (fn.name === 'nodeCodes') return ['GZTTMP011'];
      if (fn.name === 'openNativeNode') return { request: { method: 'GET', httpStatus: 200 } };
      return true;
    },
  };
  const result = await openNode({}, page, { nodeName: 'UI模板' });
  assert.equal(result.status, 'opened');
  assert.equal(gotoUrl, 'https://global.yonyoucloud.com/');
});

test('matchesTemplateFilterTags accepts both Chinese and English workbench filter tags', async () => {
  const { matchesTemplateFilterTags } = await import('../scripts/asp-workbench.mjs');
  assert.equal(matchesTemplateFilterTags({
    terminalTag: '终端类型:PC',
    orgTag: '组织管理:企业账号级',
    viewTag: '页面类型:通用报销单',
    view: '通用报销单',
  }), true);
  assert.equal(matchesTemplateFilterTags({
    terminalTag: 'Terminal Type: PC',
    orgTag: 'Organization Management: Enterprise Account Level',
    viewTag: 'Page Type: General Reimbursement',
    view: 'General Reimbursement',
  }), true);
  assert.equal(matchesTemplateFilterTags({
    terminalTag: 'Terminal Type: Mobile',
    orgTag: 'Organization: Enterprise',
    viewTag: 'Page Type: List',
    view: 'List',
  }), false);
});

test('rankDocumentCandidates ranks localized bilingual matches and avoids empty candidates', async () => {
  const { rankDocumentCandidates } = await import('../scripts/asp-workbench.mjs');
  const leaves = [
    { documentName: 'Sales Order', documentPath: ['Supply Chain', 'Sales Order'] },
    { documentName: 'General Expense Reimbursement', documentPath: ['Finance', 'Expense', 'General Expense Reimbursement'] },
    { documentName: 'Travel Reimbursement', documentPath: ['Finance', 'Expense', 'Travel Reimbursement'] },
    { documentName: 'Loan Application', documentPath: ['Finance', 'Expense', 'Loan Application'] },
  ];
  const travel = rankDocumentCandidates(leaves, { documentName: '差旅报销单' });
  assert.equal(travel[0].documentName, 'Travel Reimbursement');
  const general = rankDocumentCandidates(leaves, { documentName: '通用报销单' });
  assert.equal(general[0].documentName, 'General Expense Reimbursement');
  const partial = rankDocumentCandidates(leaves, { documentName: 'Travel Claim (ASP)' });
  assert.equal(partial[0].documentName, 'Travel Reimbursement');
  const unrelated = rankDocumentCandidates(leaves, { documentName: 'NonexistentXYZ', limit: 2 });
  assert.equal(unrelated.length, 2);
});

test('queryTemplates attaches ranked candidates and strips allLeaves on document_not_found', async () => {
  const { queryTemplates } = await import('../scripts/asp-workbench.mjs');
  const page = queryPage({
    status: 'document_not_found',
    documentName: '差旅费报销单',
    candidates: [],
    allLeaves: [
      { documentName: 'Purchase Contract', documentPath: ['Supply', 'Purchase Contract'] },
      { documentName: 'Travel Reimbursement', documentPath: ['Finance', 'Expense', 'Travel Reimbursement'] },
      { documentName: 'General Reimbursement', documentPath: ['Finance', 'Expense', 'General Reimbursement'] },
    ],
  });
  const result = await queryTemplates({}, page, { documentName: '差旅费报销单' });
  assert.equal(result.status, 'document_not_found');
  assert.equal(result.transport, 'api');
  assert.equal('allLeaves' in result, false);
  assert.equal(result.totalLeaves, 3);
  assert.equal(result.candidates[0].documentName, 'Travel Reimbursement');
});

test('openTemplateList populates fallback candidates via fetchLeftTreeLeaves when tree filter misses', async () => {
  const { openTemplateList } = await import('../scripts/asp-workbench.mjs');
  const page = {
    async url() { return 'https://global.yonyoucloud.com/'; },
    async fill() {},
    async press() {},
    async evaluate(fn) {
      if (fn.name === 'nodeCodes') return ['GZTTMP011'];
      if (fn.name === 'openNativeNode') return { request: { method: 'GET', httpStatus: 200 } };
      if (fn.name === 'documentNodes') return [];
      if (fn.name === 'fetchLeftTreeLeaves') {
        return [
          { documentName: 'Fixed Asset Card', documentPath: ['Assets', 'Fixed Asset Card'] },
          { documentName: 'Business Entertainment Reimbursement', documentPath: ['Finance', 'Business Entertainment Reimbursement'] },
        ];
      }
      return true;
    },
  };
  const result = await openTemplateList({}, page, { documentName: '业务招待报销单' });
  assert.equal(result.status, 'document_not_found');
  assert.equal(result.documentName, '业务招待报销单');
  assert.equal(result.candidates[0].documentName, 'Business Entertainment Reimbursement');
});

test('enterprise catalog matches transaction IDs without treating names or different IDs as a match', async t => {
  const { queryTemplates } = await import('../scripts/asp-workbench.mjs');
  const doc = { name: 'Expense', appCode: 'EXP', serviceCode: 'expense' };
  const bill = { billType: 'Voucher', billName: doc.name, billNo: 'expense', ownDomain: 'exp',
    domainKey: 'exp', billUiType: 'voucher', regType: 'register', appCode: 'EXP', wbServiceCode: 'expense' };
  const rows = [{ tplId: '120', tplName: 'Meal', transTypeName: 'Meal', transTypeId: '450',
    assignTransTypeIdList: ['450', '451'] }];
  const previous = global.window;
  global.window = { cb: { rest: { ajax(path, opts) {
    const data = path.includes('getLeftTree') ? [doc] : path.includes('getTplGroupType')
      ? { terminalTypes: [{ terminalType: '1', bills: [bill] }] } : rows;
    opts.callback(null, data);
  } } } };
  t.after(() => { if (previous === undefined) delete global.window; else global.window = previous; });
  const page = queryPage();
  const evaluate = page.evaluate.bind(page);
  page.evaluate = (fn, arg) => fn.name === 'queryNativeTemplates' ? fn(arg) : evaluate(fn, arg);
  for (const [transactionType, expected] of [['450', 1], ['451', 1], ['Meal', 1], ['999', 0]]) {
    const result = await queryTemplates({}, page, { documentName: 'Expense', templateId: '120', transactionType });
    assert.equal(result.matchCount, expected);
    if (expected) assert.equal(result.rows[0].transactionType, 'Meal');
  }
});
