'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer } = require('../src/mcp');
const { createService } = require('../src/service');

const nccPromise = import('../scripts/ncc-core.mjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'browser-ai-ncc-test-'));
}

async function withClient(t, service, dataDir) {
  const server = createMcpServer(service, 'execution');
  const client = new Client({ name: 'ncc-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => {
    await client.close();
    await server.close();
    service.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return client;
}

function makeFakePage({ initialUrl, evaluate }) {
  let currentUrl = initialUrl;
  const navs = [];
  const evalCalls = [];
  return {
    navs,
    evalCalls,
    async url() { return currentUrl; },
    async goto(next) { navs.push(next); currentUrl = next; },
    async evaluate(fn, arg) {
      evalCalls.push({ fn: fn.toString(), arg });
      return evaluate({ fn: fn.toString(), arg, getUrl: () => currentUrl, setUrl: u => { currentUrl = u; } });
    }
  };
}

test('ncc-core helpers normalize paths, parse totals, pick slices and clip large payloads', async () => {
  const ncc = await nccPromise;
  assert.equal(ncc.normalizeRelPath('../../../../arap/payablebill/index.html#/list'), '../../../../arap/payablebill/index.html#/list');
  assert.equal(ncc.normalizeRelPath('/nccloud/resources/fa/faimport/excelimport/list/index.html'), '../../../../fa/faimport/excelimport/list/index.html');
  assert.equal(ncc.normalizeRelPath('epmp/tb/tbDataCenter/list/index.html'), '../../../../epmp/tb/tbDataCenter/list/index.html');
  assert.equal(ncc.parseTotalText('查询成功，共 1,234 条'), 1234);
  assert.equal(ncc.parseTotalText('Total: 299'), 299);
  assert.equal(ncc.parseTotalText('暂无数据'), null);
  assert.deepEqual(ncc.pickPaths({ data: { count: 2, rows: ['a', 'b'] } }, ['data.count']), { 'data.count': 2 });
  const clipped = ncc.clipPayload({ big: 'x'.repeat(2000) }, 500);
  assert.equal(clipped.truncated, true);
  assert.equal(clipped.data.truncated, true);
  assert.deepEqual(clipped.data.keys, ['big']);
});

test('searchNode flattens nested menu tree and openNode opens via openapp2.do even from about:blank', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://acc.example.test/nccloud/resources/workbench/public/common/main/index.html';
  const stored = {};
  const page = makeFakePage({
    initialUrl: 'about:blank',
    evaluate: ({ fn, arg, setUrl }) => {
      if (fn.includes('window[\'nc-lightapp-front\']') && !arg) return true;
      if (arg?.url === '/nccloud/platform/appregister/searchmenuitem.do') {
        return {
          ok: true, targetUsed: 'top', success: true,
          response: {
            data: [
              { name: '应付管理', children: [
                { appcode: '20080PBM402', pagecode: '20080PBM_LIST', name: '期初应付单', appid: 'APP-AP' },
                { appcode: '20080PBM402', pagecode: '20080PBM_LIST', name: '期初应付单', appid: 'APP-AP' }
              ] }
            ]
          }
        };
      }
      if (arg?.url === '/nccloud/platform/appregister/openapp2.do') {
        return {
          ok: true, targetUsed: 'top', success: true,
          response: {
            data: {
              appid: 'APP-AP',
              pagecode: '20080PBM_LIST',
              pageurl: '../../../../arap/payablebill/payablebill/main/index.html#/list',
              menu: '期初应付单',
              module: '应付管理',
              is_haspower: true
            }
          }
        };
      }
      if (arg?.nodeKey && arg?.relPath) {
        stored[arg.nodeKey] = arg.relPath;
        setUrl(wbUrl + arg.hash);
        return undefined;
      }
      if (arg?.expectedPathPart) {
        assert.equal(arg.expectedPathPart, 'arap/payablebill/payablebill/main/index.html');
        return { frameUrl: 'https://acc.example.test/nccloud/resources/arap/payablebill/payablebill/main/index.html#/list', hasAjax: true };
      }
      return null;
    }
  });

  const opened = await ncc.openNode(page, { keyword: '期初应付单', runUrl: wbUrl, timeoutMs: 2000 });
  assert.equal(opened.ok, true);
  assert.equal(opened.nodeKey, '20080PBM402-20080PBM_LIST');
  assert.equal(opened.hasAjax, true);
  assert.equal(page.navs[0], wbUrl);
  assert.equal(stored['20080PBM402-20080PBM_LIST'], '../../../../arap/payablebill/payablebill/main/index.html#/list');
});

test('openNode refuses ambiguous keyword matches and missing permissions without guessing', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://acc.example.test/nccloud/resources/workbench/public/common/main/index.html#/';
  const ambiguousPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ fn, arg }) => {
      if (fn.includes('window[\'nc-lightapp-front\']') && !arg) return true;
      if (arg?.url === '/nccloud/platform/appregister/searchmenuitem.do') {
        return {
          ok: true, targetUsed: 'top', success: true,
          response: { data: [
            { appcode: 'A1', name: '应付单-集团' },
            { appcode: 'A2', name: '应付单-组织' }
          ] }
        };
      }
      return null;
    }
  });
  const ambiguous = await ncc.openNode(ambiguousPage, { keyword: '应付单', timeoutMs: 2000 });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.reason, 'ambiguous_node');
  assert.equal(ambiguous.candidates.length, 2);

  const deniedPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ fn, arg }) => {
      if (fn.includes('window[\'nc-lightapp-front\']') && !arg) return true;
      if (arg?.url === '/nccloud/platform/appregister/openapp2.do') {
        return { ok: true, targetUsed: 'top', success: true, response: { data: { is_haspower: false, menu: '受限节点' } } };
      }
      return null;
    }
  });
  const denied = await ncc.openNode(deniedPage, { appcode: '9999', timeoutMs: 2000 });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'no_permission');
});

test('callAjax validates NC Cloud .do path and projects selected paths', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://acc.example.test/nccloud/resources/workbench/public/common/main/index.html#/';
  const page = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => ({
      ok: true, targetUsed: 'frame', success: true,
      response: { success: true, data: { total: 5, rows: [{ code: 'D1' }], noise: 'ignored' } }
    })
  });
  await assert.rejects(ncc.callAjax(page, { url: 'https://evil.example/api' }), /\/nccloud\//);
  const res = await ncc.callAjax(page, { url: '/nccloud/baseapp/dept/treeQuery.do', data: { pk_org: 'ORG1' }, pick: ['data.total', 'data.rows'] });
  assert.equal(res.ok, true);
  assert.equal(res.targetUsed, 'frame');
  assert.deepEqual(res.data, { 'data.total': 5, 'data.rows': [{ code: 'D1' }] });
});

test('glOpeningTotals and faCardsSummary compute exact-cents sums and avoid billtype trap', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://acc.example.test/nccloud/resources/workbench/public/common/main/index.html#/';
  const glPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      assert.equal(arg.url, '/nccloud/gl/voucher/getInit.do');
      return {
        ok: true, targetUsed: 'frame', success: true,
        response: { data: { initvos: [
          { endflag: { value: 'N' }, localdebitamount: { value: '500.00' }, localcreditamount: { value: '0' } },
          { endflag: { value: 'Y' }, localdebitamount: { value: '100.10' }, localcreditamount: { value: '99.85' } },
          { endflag: { value: 'Y' }, localdebitamount: { value: '0' }, localcreditamount: { value: '0.25' } }
        ] } }
      };
    }
  });
  const gl = await ncc.glOpeningTotals(glPage, { bookId: 'B1', year: 2026, period: 11, currencyId: 'HKD', autoOpen: false });
  assert.deepEqual(gl, { ok: true, bookId: 'B1', year: '2026', period: '11', currencyId: 'HKD', leaves: 2, debit: 100.1, credit: 100.1, amountDiff: 0 });

  const faPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      assert.equal(arg.url, '/nccloud/fa/facard/querylist.do');
      assert.equal(Object.hasOwn(arg.data, 'billtype'), false, 'billtype must never be sent to FA querylist.do');
      return {
        ok: true, targetUsed: 'frame', success: true,
        response: {
          data: {
            list_head: {
              pageinfo: { total: 2 },
              rows: [
                { values: { asset_code: { value: 'FA01' }, asset_name: { value: 'Engine A' }, originvalue: { value: '1,000.50' }, accudep: { value: '200.25' }, netvalue: { value: '800.25' } } },
                { values: { asset_code: { value: 'FA02' }, asset_name: { value: 'Engine B' }, originvalue: { value: '500.00' }, accudep: { value: '100.00' }, netvalue: { value: '400.00' } } }
              ]
            }
          }
        }
      };
    }
  });
  const fa = await ncc.faCardsSummary(faPage, { pkOrg: '4317', expectedCount: 2, expectedOriginSum: 1500.5 });
  assert.equal(fa.ok, true);
  assert.equal(fa.total, 2);
  assert.equal(fa.uniqueCodes, 2);
  assert.equal(fa.originValueSum, 1500.5);
  assert.equal(fa.accuDepSum, 300.25);
  assert.equal(fa.netValueSum, 1200.25);
});

test('arapOpeningSummary reads zero-selector table sums, empty state and rejects org mismatch', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://acc.example.test/nccloud/resources/workbench/public/common/main/index.html#/ifr?page=20080PBM402-20080PBM_LIST';

  const apPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      if (typeof arg === 'string') return true; // currentModuleOk
      return {
        actualPath: '/nccloud/resources/arap/payablebill/payablebill/main/index.html',
        parsedTotal: 2,
        emptyState: false,
        searchFields: [{ label: '财务组织', value: '4317 香港货运航空有限公司' }],
        headers: ['单据编号', '币种', '组织本币金额'],
        columns: { codeCol: 0, currCol: 1, localCol: 2 },
        visibleCount: 2,
        parsedRows: [
          { code: 'AP-01', currency: 'USD', localAmount: '1,000.25' },
          { code: 'AP-02', currency: 'HKD', localAmount: '-0.25' }
        ],
        sampleRows: [{ '单据编号': 'AP-01', '币种': 'USD', '组织本币金额': '1,000.25' }],
        footerSummary: { '组织本币金额': '1,000.00' }
      };
    }
  });
  const ap = await ncc.arapOpeningSummary(apPage, { side: 'ap', expectedOrg: '4317', expectedCount: 2, expectedLocalSum: 1000 });
  assert.equal(ap.ok, true);
  assert.equal(ap.total, 2);
  assert.equal(ap.localAmountSum, 1000);
  assert.deepEqual(ap.currencies, ['HKD', 'USD']);

  const wrongOrg = await ncc.arapOpeningSummary(apPage, { side: 'ap', expectedOrg: '1009' });
  assert.equal(wrongOrg.ok, false);
  assert.equal(wrongOrg.reason, 'org_mismatch');

  const emptyPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      if (typeof arg === 'string') return true;
      return {
        actualPath: '/nccloud/resources/arap/receivablebill/recbill/main/index.html',
        parsedTotal: null,
        emptyState: true,
        searchFields: [{ label: '财务组织', value: '4317' }],
        headers: [],
        columns: { codeCol: -1, currCol: -1, localCol: -1 },
        visibleCount: 0,
        parsedRows: [],
        sampleRows: [],
        footerSummary: null
      };
    }
  });
  const emptyAr = await ncc.arapOpeningSummary(emptyPage, { side: 'ar', expectedCount: 0, expectedLocalSum: 0 });
  assert.equal(emptyAr.ok, true);
  assert.equal(emptyAr.total, 0);
  assert.equal(emptyAr.localAmountSum, 0);
});

test('MCP routes domain_tag first, defaults flagship, unlocks ncc_core/ncc_opening for 高级版 and verifies run_finish in one call', async t => {
  const executed = [];
  const adapter = {
    async run(options) {
      executed.push(options);
      if (options.businessTool === 'ncc_arap_opening_summary') {
        return {
          state: 'succeeded',
          result: { ok: true, side: 'ap', total: 299, localAmountSum: 12345.67, complete: true },
          spaceId: 77,
          executionStopped: true
        };
      }
      return { state: 'succeeded', result: { ok: true, tool: options.businessTool }, spaceId: 77, executionStopped: true };
    },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };

  const dataDir = tempDir();
  const service = createService({ dataDir, egoAdapter: adapter, waitMs: 5 });
  const client = await withClient(t, service, dataDir);
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent.data;

  // 1. domain_tag is listed first in run_begin schema AND tools/list stays free of 高级版 tool details until selected
  const tools = (await client.listTools()).tools;
  const runBeginTool = tools.find(tool => tool.name === 'run_begin');
  assert.equal(Object.keys(runBeginTool.inputSchema.properties)[0], 'domain_tag');
  const listedJson = JSON.stringify(tools);
  assert.doesNotMatch(listedJson, /ncc_core|ncc_opening|ncc_open|ncc_ajax|openapp2|nc-lightapp-front/);

  // 2. Any host containing yonyoucloud auto-resolves to default flagship edition with zero 高级版 leakage
  const cloudRun = await call('run_begin', {
    requestId: 'cloud-1',
    goal: '核对报销单字段',
    url: 'https://global.yonyoucloud.com/#/index',
    criteria: []
  });
  assert.equal(cloudRun.domain_tag, '超级版和旗舰版');
  assert.ok(cloudRun.editionRoute.productToolActions.includes('config_sync'));
  assert.doesNotMatch(JSON.stringify(cloudRun), /ncc_core|ncc_opening|premium-readbacks|ncc-fastpath/);

  const cloudCnRun = await call('run_begin', {
    requestId: 'cloud-cn-1',
    goal: '打开工作台',
    url: 'https://c2.yonyoucloud.cn/workbench',
    criteria: []
  });
  assert.equal(cloudCnRun.domain_tag, '超级版和旗舰版');

  // 3. Generic untagged run defaults product_tools to flagship with notice
  const untaggedRun = await call('run_begin', {
    requestId: 'untagged-1',
    goal: '查看目录',
    url: 'https://portal.example.test/',
    criteria: []
  });
  assert.equal(untaggedRun.editionRoute.edition, '超级版和旗舰版');
  assert.equal(untaggedRun.editionRoute.defaulted, true);
  const untaggedBrowse = await call('product_tools', { runId: untaggedRun.runId });
  assert.equal(untaggedBrowse.defaultedEdition, true);
  assert.ok(untaggedBrowse.actions.includes('fields'));
  assert.equal(untaggedBrowse.actions.includes('ncc_core'), false);

  // 4. Explicit foreign domain_tag stays isolated
  const foreignRun = await call('run_begin', {
    domain_tag: '其他版本',
    requestId: 'foreign-1',
    goal: '检查页面',
    url: 'https://global.yonyoucloud.com/other',
    criteria: []
  });
  assert.equal(foreignRun.domain_tag, '其他版本');
  assert.deepEqual((await call('product_tools', { runId: foreignRun.runId })).actions, []);

  // 5. 高级版 run exposes ncc_core & ncc_opening, blocks YonBuilder ops, and runs inline even when premium-readbacks also matched
  const advRun = await call('run_begin', {
    domain_tag: '高级版',
    requestId: 'adv-ap-1',
    goal: '复核期初应付单导入结果（ARAP 期初）',
    url: 'https://acc.hongkongair.net/nccloud/resources/workbench/public/common/main/index.html',
    criteria: [{ id: 'ap-total', path: 'total', equals: 299 }]
  });
  assert.equal(advRun.domain_tag, '高级版');
  assert.deepEqual(advRun.editionRoute.productToolActions, ['ncc_core', 'ncc_opening']);
  assert.deepEqual(advRun.editionRoute.operations.ncc_core, ['ncc_search_node', 'ncc_open', 'ncc_ajax', 'ncc_inspect']);
  assert.equal(advRun.editionRoute.guide, 'ncc-fastpath.md');
  assert.ok(advRun.scriptCache.matches.some(m => m.id === 'premium-readbacks'));

  const coreCatalog = await call('product_tools', { runId: advRun.runId, action: 'ncc_core' });
  assert.deepEqual(coreCatalog.operations.map(o => o.operation), ['ncc_search_node', 'ncc_open', 'ncc_ajax', 'ncc_inspect']);
  const openingCatalog = await call('product_tools', { runId: advRun.runId, action: 'ncc_opening' });
  assert.deepEqual(openingCatalog.operations.map(o => o.operation), ['ncc_gl_opening_totals', 'ncc_fa_cards_summary', 'ncc_arap_opening_summary']);

  // Cross-edition guard: flagship cannot call ncc_open; advanced gets empty fields catalog with hint
  const cross = await call('product_tools', {
    runId: cloudRun.runId, action: 'ncc_core', operation: 'ncc_open', args: { requestId: 'x', appcode: '20080PBM402' }
  });
  assert.equal(cross.code, 'INVALID_ARGUMENT');
  const advFields = await call('product_tools', { runId: advRun.runId, action: 'fields' });
  assert.deepEqual(advFields.operations, []);
  assert.deepEqual(advFields.availableActions, ['ncc_core', 'ncc_opening']);

  // 6. ncc_ajax read-mode safety guard rejects mutating .do endpoints
  const blockedWrite = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_core',
    operation: 'ncc_ajax',
    args: { requestId: 'bad-write', url: '/nccloud/baseapp/dept/cardsave.do', mode: 'read', data: {} }
  });
  assert.equal(blockedWrite.code, 'INVALID_ARGUMENT');
  assert.match(blockedWrite.message, /mode: "write"/);

  // Explicit mode: "write" runs as purpose:"execute" and advances lastWriteSequence
  const writeCall = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_core',
    operation: 'ncc_ajax',
    args: { requestId: 'good-write', url: '/nccloud/baseapp/dept/cardsave.do', mode: 'write', data: { pk: '1' } }
  });
  assert.equal(writeCall.state, 'succeeded');
  assert.equal(writeCall.observationId, undefined);
  assert.equal(executed.at(-1).purpose, 'execute');

  // 7. Single-call inline ncc_arap_opening_summary bypasses script_briefing_required and directly verifies run_finish
  const readback = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_opening',
    operation: 'ncc_arap_opening_summary',
    args: { requestId: 'ap-read-1', side: 'ap', expectedCount: 299 }
  });
  assert.equal(readback.state, 'succeeded');
  assert.equal(readback.result.total, 299);
  assert.ok(readback.observationId, 'observe product tool returns observationId directly');

  const finished = await call('run_finish', {
    runId: advRun.runId,
    requestId: 'adv-finish-1',
    outcome: 'succeeded',
    verification: [{ criterionId: 'ap-total', observationId: readback.observationId }]
  });
  assert.equal(finished.feedback.outcome, 'succeeded');
});
