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
const { Store } = require('../src/storage');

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

test('ncc-core helpers normalize paths, enforce strict amounts, parse totals and clip payloads', async () => {
  const ncc = await nccPromise;
  assert.equal(ncc.normalizeRelPath('../../../../arap/payablebill/index.html#/list'), '../../../../arap/payablebill/index.html#/list');
  assert.equal(ncc.normalizeRelPath('/nccloud/resources/fa/faimport/excelimport/list/index.html'), '../../../../fa/faimport/excelimport/list/index.html');
  assert.equal(ncc.normalizeRelPath('epmp/tb/tbDataCenter/list/index.html'), '../../../../epmp/tb/tbDataCenter/list/index.html');

  // Missing, null or blank accounting values MUST throw instead of silently summing to 0.
  assert.throws(() => ncc.amountInCents(undefined, 'debit'), /Missing debit/);
  assert.throws(() => ncc.amountInCents(null, 'credit'), /Missing credit/);
  assert.throws(() => ncc.amountInCents('', 'debit'), /Missing debit/);
  assert.throws(() => ncc.amountInCents({ value: '' }, 'debit'), /Missing debit/);
  assert.equal(ncc.amountInCents({ value: '0' }, 'debit'), 0n);
  assert.equal(ncc.amountInCents({ value: '-1,234.56' }, 'debit'), -123456n);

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
  const wbUrl = 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html';
  const stored = {};
  const page = makeFakePage({
    initialUrl: 'about:blank',
    evaluate: ({ fn, arg, setUrl }) => {
      if (fn.includes('nc-lightapp-front') && !arg) return true;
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
        return { frameUrl: 'https://erp.example.test/nccloud/resources/arap/payablebill/payablebill/main/index.html#/list', hasAjax: true };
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
  const wbUrl = 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html#/';
  const ambiguousPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ fn, arg }) => {
      if (fn.includes('nc-lightapp-front') && !arg) return true;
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
      if (fn.includes('nc-lightapp-front') && !arg) return true;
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

test('glOpeningTotals rejects missing debit/credit fields instead of certifying zero balance', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html#/';

  const validPage = makeFakePage({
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
  const gl = await ncc.glOpeningTotals(validPage, { bookId: 'BOOK-01', year: 2026, period: 11, currencyId: 'CUR-01', autoOpen: false });
  assert.deepEqual(gl, { ok: true, bookId: 'BOOK-01', year: '2026', period: '11', currencyId: 'CUR-01', leaves: 2, debit: 100.1, credit: 100.1, amountDiff: 0 });

  // Regression: leaf rows missing debit/credit fields MUST reject, never return ok:true / 0 balance.
  const missingAmountsPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: () => ({
      ok: true, targetUsed: 'frame', success: true,
      response: { data: { initvos: [{ endflag: { value: 'Y' } }] } }
    })
  });
  await assert.rejects(
    ncc.glOpeningTotals(missingAmountsPage, { bookId: 'BOOK-01', year: 2026, period: 11, currencyId: 'CUR-01', autoOpen: false }),
    /Missing 账簿本币借方累计/
  );
});

test('faCardsSummary fails closed on empty responses, missing totals, page caps and missing values', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html#/';

  const goodPage = makeFakePage({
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
                { values: { asset_code: { value: 'FA01' }, asset_name: { value: 'Asset A' }, originvalue: { value: '1,000.50' }, accudep: { value: '200.25' }, netvalue: { value: '800.25' } } },
                { values: { asset_code: { value: 'FA02' }, asset_name: { value: 'Asset B' }, originvalue: { value: '500.00' }, accudep: { value: '100.00' }, netvalue: { value: '400.00' } } }
              ]
            }
          }
        }
      };
    }
  });
  const fa = await ncc.faCardsSummary(goodPage, { pkOrg: 'ORG-01', expectedCount: 2, expectedOriginSum: 1500.5 });
  assert.equal(fa.ok, true);
  assert.equal(fa.complete, true);
  assert.equal(fa.originValueSum, 1500.5);

  // Regression 1: empty {} payload must reject instead of returning complete:true, total:0.
  const emptyPayloadPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: () => ({ ok: true, targetUsed: 'frame', success: true, response: { success: true, data: {} } })
  });
  await assert.rejects(ncc.faCardsSummary(emptyPayloadPage, { pkOrg: 'ORG-01' }), /Malformed or empty FA/);

  // Regression 2: missing server total must return complete:false, ok:false.
  const noTotalPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: () => ({
      ok: true, targetUsed: 'frame', success: true,
      response: { data: { list_head: { rows: [
        { values: { asset_code: { value: 'FA01' }, originvalue: { value: '10' }, accudep: { value: '1' }, netvalue: { value: '9' } } }
      ] } } }
    })
  });
  const noTotal = await ncc.faCardsSummary(noTotalPage, { pkOrg: 'ORG-01', pageSize: 10 });
  assert.equal(noTotal.ok, false);
  assert.equal(noTotal.complete, false);
  assert.equal(noTotal.reason, 'missing_total');

  // Regression 3: reaching maxPages with full pages (even without total) must flag truncation.
  const cappedPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => ({
      ok: true, targetUsed: 'frame', success: true,
      response: { data: { list_head: { rows: [
        { values: { asset_code: { value: `FA-${arg.data.pageInfo.pageIndex}` }, originvalue: { value: '10' }, accudep: { value: '1' }, netvalue: { value: '9' } } }
      ] } } }
    })
  });
  const capped = await ncc.faCardsSummary(cappedPage, { pkOrg: 'ORG-01', pageSize: 1, maxPages: 2 });
  assert.equal(capped.ok, false);
  assert.equal(capped.complete, false);
  assert.equal(capped.truncatedByMaxPages, true);
  assert.equal(capped.reason, 'page_limit_reached');

  // Regression 4: missing originvalue on a card row must reject instead of summing as 0.
  const missingValPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: () => ({
      ok: true, targetUsed: 'frame', success: true,
      response: { data: { list_head: { pageinfo: { total: 1 }, rows: [
        { values: { asset_code: { value: 'FA01' }, accudep: { value: '0' }, netvalue: { value: '0' } } }
      ] } } }
    })
  });
  await assert.rejects(ncc.faCardsSummary(missingValPage, { pkOrg: 'ORG-01' }), /Missing originvalue/);
});

test('arapOpeningSummary enforces org match, empty state and strict amount parsing', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html#/ifr?page=20080PBM402-20080PBM_LIST';

  const apPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      if (typeof arg === 'string') return true;
      return {
        actualPath: '/nccloud/resources/arap/payablebill/payablebill/main/index.html',
        parsedTotal: 2,
        emptyState: false,
        searchFields: [{ label: '财务组织', value: 'ORG-01 Example Co Ltd' }],
        headers: ['单据编号', '币种', '组织本币金额'],
        columns: { codeCol: 0, currCol: 1, localCol: 2 },
        visibleCount: 2,
        parsedRows: [
          { code: 'AP-01', currency: 'USD', localAmount: '1,000.25' },
          { code: 'AP-02', currency: 'CNY', localAmount: '-0.25' }
        ],
        sampleRows: [{ '单据编号': 'AP-01', '币种': 'USD', '组织本币金额': '1,000.25' }],
        footerSummary: { '组织本币金额': '1,000.00' }
      };
    }
  });
  const ap = await ncc.arapOpeningSummary(apPage, { side: 'ap', expectedOrg: 'ORG-01', expectedCount: 2, expectedLocalSum: 1000 });
  assert.equal(ap.ok, true);
  assert.equal(ap.total, 2);
  assert.equal(ap.localAmountSum, 1000);
  assert.deepEqual(ap.currencies, ['CNY', 'USD']);

  const wrongOrg = await ncc.arapOpeningSummary(apPage, { side: 'ap', expectedOrg: 'ORG-99' });
  assert.equal(wrongOrg.ok, false);
  assert.equal(wrongOrg.reason, 'org_mismatch');

  const missingAmountPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      if (typeof arg === 'string') return true;
      return {
        actualPath: '/nccloud/resources/arap/payablebill/payablebill/main/index.html',
        parsedTotal: 1,
        emptyState: false,
        searchFields: [],
        headers: ['单据编号', '币种', '组织本币金额'],
        columns: { codeCol: 0, currCol: 1, localCol: 2 },
        visibleCount: 1,
        parsedRows: [{ code: 'AP-01', currency: 'CNY', localAmount: '' }],
        sampleRows: [],
        footerSummary: null
      };
    }
  });
  await assert.rejects(ncc.arapOpeningSummary(missingAmountPage, { side: 'ap' }), /Missing localAmount/);
});

test('masterQuery supports verified read-only NC Cloud archives and fails closed on incomplete pages', async () => {
  const ncc = await nccPromise;
  const wbUrl = 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html#/';

  // 1. bankacc preserves display names for bankType & bankDoc
  const bankPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      assert.equal(arg.url, '/nccloud/uapbd/bankacc/queryGridData.do');
      assert.equal(arg.data.querycondition.conditions[0].value.firstvalue, 'ORG-01');
      return {
        ok: true, targetUsed: 'frame', success: true,
        response: { data: { bankaccount: {
          pageinfo: { total: 1 },
          rows: [{ values: {
            code: { value: 'BA01' }, name: { value: 'Main USD' }, accnum: { value: '123456' },
            enablestate: { value: '2', display: 'Enabled' },
            pk_banktype: { value: 'BT-1', display: 'Example Bank' },
            pk_bankdoc: { value: 'BD-1', display: 'Main Branch' }
          } }]
        } } }
      };
    }
  });
  const bankRes = await ncc.masterQuery(bankPage, { archive: 'bankacc', pkOrg: 'ORG-01', autoOpen: false });
  assert.equal(bankRes.ok, true);
  assert.equal(bankRes.complete, true);
  assert.equal(bankRes.rows[0].bankType, 'Example Bank');
  assert.equal(bankRes.rows[0].bankDoc, 'Main Branch');

  // 2. account preserves distinct pk_accasoa and pk_account plus accass pk_entity list
  const acctPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      assert.equal(arg.url, '/nccloud/uapbd/account/ListAccountQuickAssistAction.do');
      return {
        ok: true, targetUsed: 'frame', success: true,
        response: { data: { list_quickcal_listaccountitem: {
          rows: [{ values: {
            code: { value: '1002' }, name: { value: 'Cash at Bank' },
            pk_accasoa: { value: 'PK-ASOA-1' }, pk_account: { value: 'PK-ACCT-1' },
            pk_currentchart: { value: 'CHART-1' },
            accass: { value: [{ pk_entity: 'ENT-001', isempty: false, isnonleafused: false }] }
          } }]
        } } }
      };
    }
  });
  const acctRes = await ncc.masterQuery(acctPage, { archive: 'account', pkAccchart: 'CHART-1', autoOpen: false });
  assert.equal(acctRes.ok, true);
  assert.equal(acctRes.rows[0].pk_accasoa, 'PK-ASOA-1');
  assert.equal(acctRes.rows[0].pk_account, 'PK-ACCT-1');
  assert.equal(acctRes.rows[0].accass[0].pk_entity, 'ENT-001');

  // 3. defdoc_list uses flat pageIndex/pageSize and fails closed when total is missing
  const defdocPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      assert.equal(arg.url, '/nccloud/riamm/defdoclist/query.do');
      assert.equal(arg.data.pageSize, '500');
      assert.equal(Object.hasOwn(arg.data, 'pageInfo'), false);
      return { ok: true, targetUsed: 'frame', success: true, response: { data: { defdoclist: { rows: [{ values: { code: { value: 'D1' } } }] } } } };
    }
  });
  const missingTotal = await ncc.masterQuery(defdocPage, { archive: 'defdoc_list', autoOpen: false });
  assert.equal(missingTotal.ok, false);
  assert.equal(missingTotal.complete, false);
  assert.equal(missingTotal.reason, 'missing_total');

  // 4. dept_tree warns about disabled-department exclusion
  const deptPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: () => ({
      ok: true, targetUsed: 'top', success: true,
      response: { data: [{ refpk: 'D1', refcode: '01', refname: 'Finance', children: [{ refpk: 'D2', refcode: '0101', refname: 'AP' }] }] }
    })
  });
  const deptRes = await ncc.masterQuery(deptPage, { archive: 'dept_tree', pkOrg: 'ORG-01' });
  assert.equal(deptRes.ok, true);
  assert.equal(deptRes.total, 2);
  assert.match(deptRes.completenessNote, /disabled departments/);
});

test('a review host with an external evaluator retains the Advanced edition across connections', t => {
  const dataDir = tempDir();
  const service = createService({ dataDir });
  const { runId } = service.begin({ requestId: 'advanced-reconnect', domain_tag: '高级版',
    goal: 'ASP 费控业务查询', url: 'https://erp.example.test/yonbip/resources/workbench/public/common/main/index.html' });
  service.close();
  const { withClient: useContext } = require('../src/client-context');
  const env = { ...process.env, BROWSER_AI_REVIEW_TOOLKIT: path.join(dataDir, 'review.py') };
  fs.writeFileSync(env.BROWSER_AI_REVIEW_TOOLKIT, 'import json,sys\nsys.stdin.read()\nprint(json.dumps({"ok":True,"domain_tags":["other"],"domain_tag":"other","external":True}))');
  const reopened = useContext({ env }, () => createService({ dataDir }));
  t.after(() => { reopened.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  assert.equal(reopened.run(runId).domain_tag, '高级版');
  const { callReviewToolkit, resolveDomainTag } = require('../src/review/review-toolkit');
  useContext({ env }, () => {
    assert.equal(resolveDomainTag({ url: 'https://erp.example.test/yonbip/resources/workbench/public/common/main/index.html' }), '高级版');
    assert.ok(callReviewToolkit('history', {}).external);
  });
});

test('reopening storage never overwrites historical YonBuilder, custom or untagged yonyoucloud runs', t => {
  const dataDir = tempDir();
  const store = new Store(dataDir);
  store.put('run', 'hist-yb', {
    runId: 'hist-yb', url: 'https://global.yonyoucloud.com/builder', goal: 'Inspect app',
    state: 'completed', domain_tag: 'YonBuilder', sequence: 1
  });
  store.put('run', 'hist-other', {
    runId: 'hist-other', url: 'https://global.yonyoucloud.com/custom', goal: 'Custom portal check',
    state: 'completed', domain_tag: '其他版本', sequence: 1
  });
  store.put('run', 'hist-untagged', {
    runId: 'hist-untagged', url: 'https://global.yonyoucloud.com/other', goal: 'Legacy portal run',
    state: 'completed', sequence: 1
  });
  store.close();

  const service = createService({ dataDir });
  t.after(() => {
    service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  assert.equal(service.run('hist-yb').domain_tag, 'YonBuilder');
  assert.equal(service.run('hist-other').domain_tag, '其他版本');
  assert.equal(service.run('hist-untagged').domain_tag, undefined);
});

test('web batches work on a generic site without a product edition; writes require a unique key', async t => {
  const executed = [];
  const dataDir = tempDir();
  const service = createService({ dataDir, egoAdapter: {
    async run(spec) {
      executed.push(spec);
      return { state: 'succeeded', result: { ok: true }, executionStopped: true };
    }
  } });
  const client = await withClient(t, service, dataDir);
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent.data;
  const url = 'https://example.test/app';
  const { runId } = await call('run_begin', { goal: '编辑网页过滤条件', url });
  const web = { frames: ['#content'], steps: [{ do: 'fill', selector: '#key', value: 'A' }] };
  const denied = [
    { purpose: 'observe' }, { purpose: 'execute' },
    { purpose: 'execute', requestId: 'conflict', code: 'return 1;' },
    { purpose: 'execute', requestId: 'conflict', args: {} }
  ];
  for (const params of denied) assert.equal((await call('browser_run', { runId, web, ...params })).code, 'INVALID_ARGUMENT');
  assert.equal(executed.length, 0);
  const edit = { runId, web, requestId: 'write', purpose: 'execute' };
  const write = await call('browser_run', edit);
  assert.equal(write.state, 'succeeded');
  assert.equal((await call('browser_run', edit)).executionId, write.executionId);
  assert.equal(executed.length, 1);
  assert.equal(executed[0].args.runUrl, url);
  assert.match(executed[0].code, /ui\.runSteps/);
  assert.ok((await call('browser_run', { runId, purpose: 'observe',
    web: { steps: [{ do: 'waitFor', selector: '#key', value: 'A' }] } })).observationId);
});

test('shared execution profiles use the same edition catalogs without inheriting another client account', async t => {
  const dataDir = tempDir();
  const file = path.join(dataDir, 'edition-sites.json');
  fs.writeFileSync(file, JSON.stringify({ flagship: 'https://f.example.test', advanced: 'https://a.example.test' }));
  const service = createService({ dataDir, clientContext: { role: 'standalone', env: {} } });
  const client = await withClient(t, service, dataDir);
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent.data;
  const flagship = await call('run_begin', { goal: '查工作台模板' });
  const advanced = await call('run_begin', { goal: '高级版网页筛选' });
  assert.equal(flagship.url, 'https://f.example.test/');
  assert.equal(advanced.url, 'https://a.example.test/');
  assert.equal(advanced.editionRoute.start.arguments.operation, 'ncc_inspect');
  assert.equal(advanced.profileId, undefined);
  for (const [action, target] of [['rule', 'yonbuilder_interaction_rule_get'],
    ['workbench', 'asp_workbench_query_templates'], ['template', 'asp_ui_template_verify_batch']]) {
    const list = await call('product_tools', { runId: flagship.runId, action });
    assert.ok(list.operations.some(op => op.operation === target));
    assert.deepEqual((await call('product_tools', { runId: advanced.runId, action })).operations, []);
  }
  const wrong = await call('product_tools', { runId: advanced.runId, operation: 'ncc_session_check', args: {} });
  assert.equal(wrong.code, 'BROWSER_BINDING_INVALID');
  const urlOnly = await call('run_begin', { goal: '按地址切换', url: 'https://other.example.test/nccloud/' });
  assert.equal(urlOnly.domain_tag, '高级版');
  assert.equal(urlOnly.url, 'https://other.example.test/nccloud/');
  fs.writeFileSync(file, '{');
  assert.equal((await call('run_begin', { goal: '查目录' })).code, 'BROWSER_BINDING_INVALID');
});

test('Advanced page receipts guide a fresh run through menu, filters and an independent read', async t => {
  const dataDir = tempDir();
  const calls = [];
  const nodeKey = 'EXAMPLE-list';
  let filter = '';
  const adapter = {
    async run({ businessTool, args }) {
      calls.push(businessTool);
      const result = { ok: true };
      if (businessTool === 'ncc_inspect') {
        result.nodeKey = nodeKey;
        result.searchFields = [{ key: 'pk_org' }, { key: 'code', textFilter: true, value: filter }];
        result.total = filter ? 1 : 0;
      }
      if (businessTool === 'ncc_query') {
        assert.equal(args.nodeKey, nodeKey);
        assert.deepEqual(args.fields, { code: 'TEST' });
        filter = args.fields.code;
        result.total = 1;
      }
      return { state: 'succeeded', result, spaceId: 77, executionStopped: true };
    },
    async finish() { return { state: 'succeeded', executionStopped: true }; },
    async recover() { return null; }
  };
  const service = createService({ dataDir, egoAdapter: adapter, clientContext: { role: 'standalone',
    env: { BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify({ file: 'unused.env' }) } } });
  const client = await withClient(t, service, dataDir);
  const follow = async ({ tool, arguments: input }) => {
    const result = await client.callTool({ name: tool, arguments: input });
    assert.ok(!result.isError, result.structuredContent?.data?.message);
    return result.structuredContent.data;
  };
  const { editionRoute } = await follow({ tool: 'run_begin',
    arguments: { goal: '在工作台做网页筛选', url: 'https://erp.example.test/nccloud/',
      criteria: [{ id: 'rows', path: 'total', equals: 1 }] } });
  const session = await follow(editionRoute.start);
  session.nextCall.arguments.args.menu = '物料-集团';
  const menu = await follow(session.nextCall);
  menu.nextCall.arguments.args.requestId = 'original-view';
  const page = await follow(menu.nextCall);
  assert.equal(page.finishExample, undefined);
  assert.match(page.next, /文本键：code/);
  page.filterExample.arguments.args.fields = { code: 'TEST' };
  const query = await follow(page.filterExample);
  const readback = await follow(query.nextCall);
  assert.ok(readback.observationId && readback.observationId !== page.observationId);
  assert.deepEqual(calls, ['ncc_session', 'ncc_open_menu', 'ncc_inspect', 'ncc_query', 'ncc_inspect']);
  assert.deepEqual(readback.filterReadback, { queryExecutionId: query.executionId,
    afterQuery: true, samePage: true, filtersMatch: true, totalMatches: true });
  assert.deepEqual(readback.finishExample.arguments.verification, [{ criterionId: 'rows', observationId: readback.observationId }]);
  const old = await follow(menu.nextCall);
  assert.equal(old.filterReadback.afterQuery, false);
  assert.equal(old.finishExample, undefined);
  filter = 'OTHER';
  const changed = await follow(query.nextCall);
  assert.equal(changed.filterReadback.totalMatches, true);
  assert.equal(changed.filterReadback.filtersMatch, false);
  assert.equal(changed.finishExample, undefined);
});

test('MCP isolates editions, requires confirmed edition, enforces read allowlist and runs 高级版 fast paths inline', async t => {
  const executed = [];
  const adapter = {
    async run(options) {
      executed.push(options);
      if (options.businessTool === 'ncc_arap_opening_summary') {
        return {
          state: 'succeeded',
          result: { ok: true, side: 'ap', total: 120, localAmountSum: 12345.67, complete: true },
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

  // 1. domain_tag is first in run_begin AND tools/list leaks ZERO 高级版 internals
  const tools = (await client.listTools()).tools;
  const runBeginTool = tools.find(tool => tool.name === 'run_begin');
  assert.equal(Object.keys(runBeginTool.inputSchema.properties)[0], 'domain_tag');
  assert.doesNotMatch(JSON.stringify(tools), /ncc_config|ncc_core|ncc_opening|ncc_master|ncc_open|ncc_ajax|ncc_api_|openapp2|nc-lightapp-front/);

  // 2. Fresh yonyoucloud runs auto-classify to 超级版和旗舰版 with zero 高级版 leakage
  const cloudRun = await call('run_begin', {
    requestId: 'cloud-1',
    goal: '核对报销单字段',
    url: 'https://global.yonyoucloud.com/#/index',
    criteria: []
  });
  assert.equal(cloudRun.domain_tag, '超级版和旗舰版');
  assert.ok(cloudRun.editionRoute.productToolActions.includes('config_sync'));
  assert.doesNotMatch(JSON.stringify(cloudRun), /ncc_core|ncc_opening|ncc_master|ncc_openapi|premium-readbacks|ncc-fastpath/);
  assert.equal((await call('product_tools', { runId: cloudRun.runId, operation: 'ncc_api_query',
    args: { code: '01', data: {} } })).code, 'INVALID_ARGUMENT');
  assert.equal((await call('product_tools', { runId: cloudRun.runId, operation: 'yonbuilder_cli',
    args: { entry: 'schema', argv: ['info'] } })).code, 'INVALID_ARGUMENT');

  const cloudCnRun = await call('run_begin', {
    requestId: 'cloud-cn-1',
    goal: '打开工作台',
    url: 'https://c2.yonyoucloud.cn/workbench',
    criteria: []
  });
  assert.equal(cloudCnRun.domain_tag, '超级版和旗舰版');
  const lookalike = await call('run_begin', { goal: '查看普通网页', url: 'https://c1.yonyoucloud.com.example.test/' });
  assert.deepEqual(lookalike.editionRoute.productToolActions, []);
  const unboundDefault = await call('run_begin', { goal: '未绑定站点不猜网址' });
  assert.equal(unboundDefault.code, 'BROWSER_BINDING_INVALID');

  // 3. Unrecognized untagged run MUST NOT unlock flagship config/write tools
  const untaggedRun = await call('run_begin', {
    requestId: 'untagged-1',
    goal: '查看目录',
    url: 'https://portal.example.test/',
    criteria: []
  });
  assert.equal(untaggedRun.domain_tag, undefined);
  assert.equal(untaggedRun.editionRoute.editionRequired, true);
  assert.deepEqual(untaggedRun.editionRoute.productToolActions, []);
  const untaggedBrowse = await call('product_tools', { runId: untaggedRun.runId });
  assert.equal(untaggedBrowse.editionRequired, true);
  assert.deepEqual(untaggedBrowse.actions, []);
  assert.deepEqual((await call('product_tools', { runId: untaggedRun.runId, action: 'fields' })).operations, []);
  const blockedConfig = await call('product_tools', {
    runId: untaggedRun.runId, action: 'config_sync', operation: 'snapshot', args: {}
  });
  assert.equal(blockedConfig.code, 'INVALID_ARGUMENT');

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

  const portal = await call('run_begin', { requestId: 'advanced-portal', goal: '只查业务数据查询入口',
    url: 'https://erp.example.test/yonbip/resources/workbench/public/common/main/index.html' });
  assert.equal(portal.domain_tag, '高级版');
  assert.equal(portal.catalogLookup.arguments.action, 'ncc_openapi');
  assert.equal(portal.editionRoute.start, undefined);
  const mixed = await call('run_begin', { goal: '打开工作台', browserRole: 'configuration',
    url: 'https://global.yonyoucloud.com/nccloud/' });
  assert.equal(mixed.code, 'INVALID_ARGUMENT');
  const wrongMdf = await call('browser_run', { purpose: 'observe', runId: portal.runId, mdf: { headerLabels: ['单号'] } });
  assert.equal(wrongMdf.code, 'INVALID_ARGUMENT');
  assert.equal(executed.length, 0);
  const apiList = await call('product_tools', { runId: portal.runId, action: 'ncc_openapi' });
  assert.ok(apiList.operations.some(item => item.operation === 'ncc_api_bills'));
  const writer = apiList.operations.find(item => item.operation === 'ncc_api_execute');
  assert.deepEqual(writer.inputSchema.required, ['runId', 'apiId', 'requestId', 'data']);
  const update = await call('run_begin', { requestId: 'advanced-update', goal: '只查应付单修改接口目录和参数',
    domain_tag: '高级版', url: 'https://erp.example.test/' });
  assert.equal(update.catalogLookup.arguments.action, 'ncc_openapi');
  const unbound = await call('product_tools', { runId: portal.runId, operation: 'ncc_api_find', args: {} });
  assert.equal(unbound.code, 'NCC_API_UNBOUND');

  // 5. 高级版 runs dynamically inject the edition-specific operations
  const advRun = await call('run_begin', {
    domain_tag: '高级版',
    requestId: 'adv-ap-1',
    goal: '复核期初应付单导入结果（ARAP 期初）',
    url: 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html',
    criteria: [{ id: 'ap-total', path: 'total', equals: 120 }]
  });
  assert.equal(advRun.domain_tag, '高级版');
  assert.deepEqual(advRun.editionRoute.productToolActions, ['ncc_config', 'ncc_core', 'ncc_opening', 'ncc_master', 'ncc_openapi', 'api_release']);
  assert.deepEqual(advRun.editionRoute.operations.ncc_openapi, ['ncc_api_catalog', 'ncc_api_describe',
    'ncc_api_query', 'ncc_api_execute', 'ncc_api_find', 'ncc_api_bills', 'ncc_api_partners']);
  assert.deepEqual(advRun.editionRoute.operations.ncc_master, ['ncc_master_query']);
  assert.equal(advRun.editionRoute.guide, 'ncc-fastpath.md');
  assert.ok(advRun.scriptCache.matches.some(m => m.id === 'premium-readbacks'));

  // 6. Strict read-only allowlist on ncc_ajax (blocks arbitrary non-allowlisted .do even without write keywords)
  for (const unverifiedUrl of ['/nccloud/gl/voucher/closeAcc.do', '/nccloud/uapbd/custom/doAction.do', '/nccloud/baseapp/dept/cardsave.do']) {
    const blocked = await call('product_tools', {
      runId: advRun.runId,
      action: 'ncc_core',
      operation: 'ncc_ajax',
      args: { requestId: `read-deny-${unverifiedUrl}`, url: unverifiedUrl, mode: 'read', data: {} }
    });
    assert.equal(blocked.code, 'INVALID_ARGUMENT');
    assert.match(blocked.message, /verified read-only allowlist/);
  }

  // Omitting mode defaults fail-safe to write (purpose:"execute", no observationId)
  const defaultModeCall = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_core',
    operation: 'ncc_ajax',
    args: { requestId: 'default-write', url: '/nccloud/gl/voucher/closeAcc.do', data: {} }
  });
  assert.equal(defaultModeCall.state, 'succeeded');
  assert.equal(defaultModeCall.observationId, undefined);
  assert.equal(executed.at(-1).purpose, 'execute');

  // Allowlisted read-only endpoint with mode:"read" runs as observe and returns observationId
  const verifiedRead = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_core',
    operation: 'ncc_ajax',
    args: { requestId: 'allowlisted-read', url: '/nccloud/baseapp/dept/treeQuery.do', mode: 'read', data: { pk_org: 'ORG-01' } }
  });
  assert.equal(verifiedRead.state, 'succeeded');
  assert.ok(verifiedRead.observationId);
  assert.equal(executed.at(-1).purpose, 'observe');

  // 7. ncc_master_query enforces archive-specific required args and runs as observe
  const missingOrg = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_master',
    operation: 'ncc_master_query',
    args: { requestId: 'bank-no-org', archive: 'bankacc' }
  });
  assert.equal(missingOrg.code, 'INVALID_ARGUMENT');
  assert.match(missingOrg.message, /pkOrg is required/);

  const masterCall = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_master',
    operation: 'ncc_master_query',
    args: { requestId: 'bank-ok', archive: 'bankacc', pkOrg: 'ORG-01' }
  });
  assert.equal(masterCall.state, 'succeeded');
  assert.ok(masterCall.observationId);

  // 8. Inline ncc_arap_opening_summary bypasses script_briefing_required and verifies run_finish
  const readback = await call('product_tools', {
    runId: advRun.runId,
    action: 'ncc_opening',
    operation: 'ncc_arap_opening_summary',
    args: { requestId: 'ap-read-1', side: 'ap', expectedCount: 120 }
  });
  assert.equal(readback.state, 'succeeded');
  assert.equal(readback.result.total, 120);
  assert.ok(readback.observationId);

  const finished = await call('run_finish', {
    runId: advRun.runId,
    requestId: 'adv-finish-1',
    outcome: 'succeeded',
    verification: [{ criterionId: 'ap-total', observationId: readback.observationId }]
  });
  assert.equal(finished.feedback.outcome, 'succeeded');
});
