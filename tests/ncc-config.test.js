'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer } = require('../src/mcp');
const { createService } = require('../src/service');
const baseline = require('../src/ncc-baseline');

const nccCorePromise = import('../scripts/ncc-core.mjs');
const nccConfigPromise = import('../scripts/ncc-config.mjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'browser-ai-ncc-cfg-test-'));
}

async function withClient(t, service, dataDir) {
  const server = createMcpServer(service, 'execution');
  const client = new Client({ name: 'ncc-cfg-client', version: '1.0.0' });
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

test('ensureNcCloudUrl accepts root-origin 高级版 URLs and fast-fails on SSO/login redirects', async () => {
  const ncc = await nccCorePromise;
  const rootPage = makeFakePage({
    initialUrl: 'chrome://new-tab-page/',
    evaluate: () => true
  });
  const url = await ncc.ensureNcCloudUrl(rootPage, 'https://erp.example.test/', 2000);
  assert.equal(url.pathname, ncc.WORKBENCH_PATH);
  assert.equal(rootPage.navs[0], 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html');

  const ssoPage = makeFakePage({
    initialUrl: 'https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize?client_id=1',
    evaluate: () => true
  });
  await assert.rejects(
    ncc.ensureNcCloudUrl(ssoPage, 'https://erp.example.test/', 2000),
    err => err.code === 'NCC_SESSION_EXPIRED'
  );
});

test('searchNode falls back to queryworkbench.do and bilingual aliases on English UI', async () => {
  const ncc = await nccCorePromise;
  const wbUrl = 'https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html#/';

  const wbPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      if (arg?.url === '/nccloud/platform/appregister/searchmenuitem.do') {
        return { ok: true, targetUsed: 'top', success: true, response: { data: [] } };
      }
      if (arg?.url === '/nccloud/platform/appregister/queryworkbench.do') {
        return {
          ok: true, targetUsed: 'top', success: true,
          response: { data: [{ appcode: '20060GBM402', pagecode: '20060GBM_LIST', name: 'Opening Receipt' }] }
        };
      }
      return null;
    }
  });
  const hit = await ncc.searchNode(wbPage, { keyword: '期初收款单' });
  assert.equal(hit.ok, true);
  assert.equal(hit.source, 'workbench_fallback');
  assert.equal(hit.items[0].appcode, '20060GBM402');

  const aliasOnlyPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      if (arg?.url === '/nccloud/platform/appregister/searchmenuitem.do') {
        return { ok: true, targetUsed: 'top', success: true, response: { data: [] } };
      }
      if (arg?.url === '/nccloud/platform/appregister/queryworkbench.do') {
        return { ok: true, targetUsed: 'top', success: true, response: { data: [] } };
      }
      return null;
    }
  });
  const aliasHit = await ncc.searchNode(aliasOnlyPage, { keyword: '模板设置-业务单元' });
  assert.equal(aliasHit.ok, true);
  assert.equal(aliasHit.source, 'alias_fallback');
  assert.equal(aliasHit.items[0].appcode, '10180TMO');
});

test('configSnapshot normalizes templates, evaluates select fields and checks account_aux cleanly', async () => {
  const cfg = await nccConfigPromise;
  const rawMeta = {
    oid: 'OID-20060RBM',
    searchArea: {
      moduletype: 'search',
      oid: 'OID-SEARCH-1',
      items: [{ attrcode: 'pk_org', label: '财务组织', visible: true, required: true }]
    },
    head_area: {
      moduletype: 'form',
      items: [
        { attrcode: 'billno', label: '单据号', visible: true, required: true, disabled: true },
        { attrcode: 'def25', label: '截止日期', visible: true, required: false, disabled: false, itemtype: 'datepicker' }
      ]
    }
  };
  const parsed = cfg.normalizeTemplateAreas(rawMeta);
  assert.equal(parsed.oid, 'OID-20060RBM');
  assert.equal(parsed.queryAreaCode, 'searchArea');
  assert.equal(parsed.fieldCount, 3);

  const selected = cfg.selectTemplateFields(parsed.areas, {
    area: 'head_area',
    fields: ['def25', 'billno', 'def99'],
    expected: { visible: true, required: false }
  });
  assert.equal(selected.matched, 1);
  assert.equal(selected.fields[0].status, 'ok');
  assert.equal(selected.fields[1].status, 'different');
  assert.deepEqual(selected.fields[1].differences, ['required']);
  assert.equal(selected.fields[2].status, 'missing');

  const auxCheck = cfg.selectAccountAux(
    [
      { code: '6001010403', name: 'Cargo Rev', pk_accasoa: 'SOA-1', pk_account: 'ACC-1', accass: [{ pk_entity: 'AUX-AIR', isempty: true, isnonleafused: false }] },
      { code: '6001010404', name: 'Charter Rev', pk_accasoa: 'SOA-2', pk_account: 'ACC-2', accass: [{ pk_entity: 'AUX-AIR', isempty: false, isnonleafused: false }] }
    ],
    [{ code: 'BG004', name: 'Aircraft Type', pk_accassitem: 'AUX-AIR' }],
    { accountCodes: ['6001010403', '6001010404', '9999'], auxCode: 'BG004', expected: { attached: true, isempty: true } }
  );
  assert.equal(auxCheck.ok, false);
  assert.equal(auxCheck.matched, 1);
  assert.equal(auxCheck.accounts[0].status, 'ok');
  assert.equal(auxCheck.accounts[1].status, 'different');
  assert.equal(auxCheck.accounts[2].status, 'missing');
});

test('local baseline store saves, archives history, diffs scope and plans offline via ncc-local-lane CLI', () => {
  const dir = tempDir();
  try {
    const host = 'uat.example.test';
    const first = baseline.saveBaseline(dir, {
      host,
      kind: 'account_aux',
      scopeKey: 'CHART-1',
      runId: 'run-1',
      observationId: 'obs-1',
      data: {
        pkAccchart: 'CHART-1',
        total: 2,
        auxItems: [{ code: 'BG004', name: 'Aircraft Type', pk_accassitem: 'AUX-AIR' }],
        accounts: [
          { code: '6001010403', name: 'Rev A', pk_accasoa: 'SOA-1', pk_account: 'ACC-1', accass: [{ pk_entity: 'AUX-AIR', isempty: false }] },
          { code: '6001010404', name: 'Rev B', pk_accasoa: 'SOA-2', pk_account: 'ACC-2', accass: [{ pk_entity: 'AUX-AIR', isempty: true }] }
        ]
      }
    });
    assert.equal(first.saved, true);
    assert.equal(first.changed, true);

    // Offline read (<5ms, zero browser)
    const manifest = baseline.readBaseline(dir, { host, kind: 'manifest' });
    assert.equal(manifest.found, true);
    assert.equal(manifest.entryCount, 1);

    const readOne = baseline.readBaseline(dir, { host, kind: 'account_aux', scopeKey: 'CHART-1', codes: ['6001010403'] });
    assert.equal(readOne.found, true);
    assert.equal(readOne.matchedCount, 1);
    assert.equal(readOne.records[0].pk_accasoa, 'SOA-1');

    // Offline plan distinguishes ready vs unchanged
    const reqFile = path.join(dir, 'req.json');
    fs.writeFileSync(reqFile, JSON.stringify({
      changes: [
        { kind: 'account_aux', pkAccchart: 'CHART-1', accountCode: '6001010403', auxCode: 'BG004', value: { isempty: true } },
        { kind: 'account_aux', pkAccchart: 'CHART-1', accountCode: '6001010404', auxCode: 'BG004', value: { isempty: true } }
      ]
    }), 'utf8');
    const laneScript = path.join(__dirname, '..', 'scripts', 'ncc-local-lane.mjs');
    const planOut = JSON.parse(execFileSync(process.execPath, [
      laneScript, 'plan', '--data-dir', dir, '--host', host, '--request', reqFile
    ], { encoding: 'utf8' }));
    assert.equal(planOut.ok, true);
    assert.equal(planOut.summary.ready, 1);
    assert.equal(planOut.summary.unchanged, 1);
    assert.equal(planOut.changes[0].pkAccasoa, 'SOA-1');

    // Update snapshot with one in-scope change and one out-of-scope change, verify diff gate
    baseline.saveBaseline(dir, {
      host,
      kind: 'account_aux',
      scopeKey: 'CHART-1',
      runId: 'run-2',
      data: {
        pkAccchart: 'CHART-1',
        total: 2,
        auxItems: [{ code: 'BG004', name: 'Aircraft Type', pk_accassitem: 'AUX-AIR' }],
        accounts: [
          { code: '6001010403', name: 'Rev A', pk_accasoa: 'SOA-1', pk_account: 'ACC-1', accass: [{ pk_entity: 'AUX-AIR', isempty: true }] },
          { code: '6001010404', name: 'Rev B', pk_accasoa: 'SOA-2', pk_account: 'ACC-2', accass: [{ pk_entity: 'AUX-AIR', isempty: false }] }
        ]
      }
    });
    const inScope = baseline.diffBaseline(dir, { host, kind: 'account_aux', scopeKey: 'CHART-1', allowedKeys: ['6001010403', '6001010404'] });
    assert.equal(inScope.ok, true);
    assert.equal(inScope.changedCount, 2);

    const outOfScope = baseline.diffBaseline(dir, { host, kind: 'account_aux', scopeKey: 'CHART-1', allowedKeys: ['6001010403'] });
    assert.equal(outOfScope.ok, false);
    assert.deepEqual(outOfScope.outOfScope, ['6001010404']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP ncc_config supports snapshot->baseline->preview->batched apply, host guards, journal locks and ergonomics', async t => {
  const dataDir = tempDir();
  const observedCalls = [];
  const service = createService({
    dataDir,
    waitMs: 5,
    egoAdapter: {
      async run(spec) {
        observedCalls.push({ businessTool: spec.businessTool, purpose: spec.purpose, args: spec.args });
        if (spec.businessTool === 'ncc_open') {
          return { state: 'succeeded', result: { ok: true, nodeKey: '10140ACCO-10140ACCO_main' }, spaceId: 77, executionStopped: true };
        }
        if (spec.businessTool === 'ncc_config_snapshot') {
          return {
            state: 'succeeded',
            spaceId: 77,
            executionStopped: true,
            result: {
              ok: true,
              kind: 'account_aux',
              pkAccchart: 'CHART-1',
              total: 2,
              auxItems: [{ code: 'BG004', name: 'Aircraft Type', pk_accassitem: 'AUX-AIR' }],
              accounts: [
                { code: '6001010403', name: 'Rev A', pk_accasoa: 'SOA-1', pk_account: 'ACC-1', accass: [{ pk_entity: 'AUX-AIR', isempty: false }] },
                { code: '6001010404', name: 'Rev B', pk_accasoa: 'SOA-2', pk_account: 'ACC-2', accass: [{ pk_entity: 'AUX-AIR', isempty: false }] }
              ],
              selectResult: {
                ok: false,
                count: 2,
                matched: 0,
                accounts: [
                  { accountCode: '6001010403', status: 'different', isempty: false },
                  { accountCode: '6001010404', status: 'different', isempty: false }
                ]
              }
            }
          };
        }
        if (spec.businessTool === 'ncc_config_preview') {
          return {
            state: 'succeeded',
            spaceId: 77,
            executionStopped: true,
            result: {
              ok: true,
              summary: { total: 2, changed: 2, unchanged: 0, conflict: 0 },
              results: spec.args.changes.map(c => ({
                key: `account_aux/${c.pkAccchart}/${c.accountCode}/${c.auxCode}`,
                kind: c.kind,
                status: 'changed',
                auxName: 'Aircraft Type',
                before: c.before,
                after: { attached: true, isempty: c.value.isempty }
              }))
            }
          };
        }
        if (spec.businessTool === 'ncc_config_apply') {
          assert.equal(spec.args.items.length, 2, 'compatible account_aux writes must batch into one save request');
          return {
            state: 'succeeded',
            spaceId: 77,
            executionStopped: true,
            result: {
              ok: true,
              saves: 1,
              pkAccchart: 'CHART-1',
              auxCode: 'BG004',
              verifiedItems: spec.args.items.map(x => ({
                accountCode: x.accountCode,
                pkAccasoa: x.pkAccasoa,
                verified: true,
                observed: { attached: true, isempty: true }
              })),
              snapshot: {
                ok: true,
                kind: 'account_aux',
                pkAccchart: 'CHART-1',
                total: 2,
                auxItems: [{ code: 'BG004', name: 'Aircraft Type', pk_accassitem: 'AUX-AIR' }],
                accounts: [
                  { code: '6001010403', name: 'Rev A', pk_accasoa: 'SOA-1', pk_account: 'ACC-1', accass: [{ pk_entity: 'AUX-AIR', isempty: true }] },
                  { code: '6001010404', name: 'Rev B', pk_accasoa: 'SOA-2', pk_account: 'ACC-2', accass: [{ pk_entity: 'AUX-AIR', isempty: true }] }
                ]
              }
            }
          };
        }
        throw new Error('Unexpected businessTool: ' + spec.businessTool);
      },
      async finish() { return { state: 'succeeded', executionStopped: true }; },
      async recover() { return null; }
    }
  });

  const client = await withClient(t, service, dataDir);
  const begin = await client.callTool({
    name: 'run_begin',
    arguments: {
      domain_tag: '高级版',
      requestId: 'ncc-cfg-run-1',
      goal: '高级版科目辅助核算配置与本地基线闭环',
      url: 'https://uat.example.test/nccloud/resources/workbench/public/common/main/index.html',
      criteria: []
    }
  });
  const runData = begin.structuredContent.data;
  const runId = runData.runId;
  assert.deepEqual(runData.editionRoute.productToolActions, ['ncc_config', 'ncc_core', 'ncc_opening', 'ncc_master', 'ncc_openapi', 'api_release']);

  // 1. Ergonomics: omit action AND omit requestId on read-only ncc_open, plus redundant args.operation.
  const openAuto = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId,
      operation: 'ncc_open',
      args: { operation: 'ncc_open', appcode: '10140ACCO' }
    }
  });
  assert.equal(openAuto.isError, undefined);
  assert.equal(openAuto.structuredContent.data.result.ok, true);

  // 2. Snapshot saves full data to local baseline while returning compact selectResult.
  const snap = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId,
      action: 'ncc_config',
      operation: 'ncc_config_snapshot',
      args: {
        kind: 'account_aux',
        pkAccchart: 'CHART-1',
        select: { accountCodes: ['6001010403', '6001010404'], auxCode: 'BG004', expected: { attached: true, isempty: true } }
      }
    }
  });
  assert.equal(snap.isError, undefined);
  assert.equal(snap.structuredContent.data.baseline.saved, true);
  assert.equal(snap.structuredContent.data.result.accounts, undefined, 'select snapshot stays compact');
  assert.equal(snap.structuredContent.data.result.selectResult.count, 2);

  // 3. Zero-browser baseline read hits saved snapshot with zero ego calls added.
  const beforeCalls = observedCalls.length;
  const baseRead = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId,
      action: 'ncc_config',
      operation: 'ncc_baseline_read',
      args: { kind: 'account_aux', scopeKey: 'CHART-1', codes: ['6001010403'] }
    }
  });
  assert.equal(observedCalls.length, beforeCalls, 'baseline read must not invoke browser');
  assert.equal(baseRead.structuredContent.data.found, true);
  assert.equal(baseRead.structuredContent.data.records[0].pk_accasoa, 'SOA-1');

  const changes = [
    {
      kind: 'account_aux', pkAccchart: 'CHART-1', accountCode: '6001010403', pk_accasoa: 'SOA-1',
      auxCode: 'BG004', auxPk: 'AUX-AIR', before: { attached: true, isempty: false }, value: { isempty: true }
    },
    {
      kind: 'account_aux', pkAccchart: 'CHART-1', accountCode: '6001010404', pkAccasoa: 'SOA-2',
      auxCode: 'BG004', auxPk: 'AUX-AIR', before: { attached: true, isempty: false }, value: { isempty: true }
    }
  ];

  // 4. Host mismatch rejected before any write.
  const wrongHost = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId, action: 'ncc_config', operation: 'ncc_config_apply',
      args: { requestId: 'apply-wrong-host', confirmHost: 'other.example.test', changes }
    }
  });
  assert.equal(wrongHost.isError, true);
  assert.equal(wrongHost.structuredContent.data.code, 'CONFIG_HOST_MISMATCH');

  // 5. Read-only host protection via BROWSER_AI_NCC_READONLY_HOSTS.
  const prevReadonly = process.env.BROWSER_AI_NCC_READONLY_HOSTS;
  process.env.BROWSER_AI_NCC_READONLY_HOSTS = 'uat.example.test';
  try {
    const blocked = await client.callTool({
      name: 'product_tools',
      arguments: {
        runId, action: 'ncc_config', operation: 'ncc_config_apply',
        args: { requestId: 'apply-ro', confirmHost: 'uat.example.test', changes }
      }
    });
    assert.equal(blocked.isError, true);
    assert.equal(blocked.structuredContent.data.code, 'CONFIG_READONLY_HOST');
  } finally {
    if (prevReadonly === undefined) delete process.env.BROWSER_AI_NCC_READONLY_HOSTS;
    else process.env.BROWSER_AI_NCC_READONLY_HOSTS = prevReadonly;
  }

  // 6. Guarded batched apply succeeds with saveRequests=1, writes journal, refreshes baseline.
  const applied = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId, action: 'ncc_config', operation: 'ncc_config_apply',
      args: { requestId: 'apply-batch-1', confirmHost: 'uat.example.test', changes }
    }
  });
  assert.equal(applied.isError, undefined);
  assert.equal(applied.structuredContent.data.complete, true);
  assert.equal(applied.structuredContent.data.saveRequests, 1);
  assert.equal(applied.structuredContent.data.results.every(r => r.state === 'verified'), true);
  const journalPath = path.join(dataDir, 'ncc-config-sync', 'apply-batch-1.jsonl');
  const lines = fs.readFileSync(journalPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.filter(l => l.state === 'pending').length, 2);
  assert.equal(lines.filter(l => l.state === 'verified').length, 2);

  // 7. Replaying same requestId fails closed via exclusive wx journal lock.
  const replay = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId, action: 'ncc_config', operation: 'ncc_config_apply',
      args: { requestId: 'apply-batch-1', confirmHost: 'uat.example.test', changes }
    }
  });
  assert.equal(replay.isError, true);

  // 8. Post-apply local baseline diff confirms exact scope (zero out-of-scope drift).
  const diffRes = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId, action: 'ncc_config', operation: 'ncc_baseline_diff',
      args: { kind: 'account_aux', scopeKey: 'CHART-1', allowedKeys: ['6001010403', '6001010404'] }
    }
  });
  assert.equal(diffRes.structuredContent.data.ok, true);
  assert.equal(diffRes.structuredContent.data.changedCount, 2);
  assert.deepEqual(diffRes.structuredContent.data.outOfScope, []);
});

test('configPreviewBatch shares one read per chart, catches pk_account trap, and marks failed apply needs_verification', async t => {
  const cfg = await nccConfigPromise;
  const wbUrl = 'https://uat.example.test/nccloud/resources/workbench/public/common/main/index.html#/';
  let listCalls = 0;
  const previewPage = makeFakePage({
    initialUrl: wbUrl,
    evaluate: ({ arg }) => {
      if (arg?.url === '/nccloud/uapbd/account/LoadAccAssItemsAction.do') {
        return {
          ok: true, targetUsed: 'frame', success: true,
          response: { data: [{ code: 'BG004', name: 'Aircraft Type', pk_accassitem: 'AUX-AIR' }] }
        };
      }
      if (arg?.url === '/nccloud/uapbd/account/ListAccountQuickAssistAction.do') {
        listCalls++;
        return {
          ok: true, targetUsed: 'frame', success: true,
          response: { data: { list_quickcal_listaccountitem: { rows: [
            { values: { code: { value: '6001010403' }, name: { value: 'Rev A' }, pk_accasoa: { value: 'SOA-1' }, pk_account: { value: 'ACC-1' }, accass: { value: [{ pk_entity: 'AUX-AIR', isempty: false }] } } },
            { values: { code: { value: '6001010404' }, name: { value: 'Rev B' }, pk_accasoa: { value: 'SOA-2' }, pk_account: { value: 'ACC-2' }, accass: { value: [{ pk_entity: 'AUX-AIR', isempty: true }] } } }
          ] } } }
        };
      }
      return null;
    }
  });
  const prev = await cfg.configPreviewBatch(previewPage, {
    autoOpen: false,
    changes: [
      { kind: 'account_aux', pkAccchart: 'CHART-1', accountCode: '6001010403', pkAccasoa: 'ACC-1', auxCode: 'BG004', auxPk: 'AUX-AIR', before: { attached: true, isempty: false }, value: { isempty: true } },
      { kind: 'account_aux', pkAccchart: 'CHART-1', accountCode: '6001010404', pkAccasoa: 'SOA-2', auxCode: 'BG004', auxPk: 'AUX-AIR', before: { attached: true, isempty: true }, value: { isempty: true } }
    ]
  });
  assert.equal(listCalls, 1, 'multiple changes on same chart must share one live list call');
  assert.equal(prev.ok, false);
  assert.equal(prev.results[0].status, 'conflict');
  assert.equal(prev.results[0].reason, 'pk_accasoa_mismatch');
  assert.equal(prev.results[1].status, 'unchanged');

  // Verify failed save/readback records needs_verification in journal without retrying.
  const dataDir = tempDir();
  let applyCalls = 0;
  const service = createService({
    dataDir,
    waitMs: 5,
    egoAdapter: {
      async run(spec) {
        if (spec.businessTool === 'ncc_config_preview') {
          return {
            state: 'succeeded', spaceId: 88, executionStopped: true,
            result: {
              ok: true,
              summary: { total: 1, changed: 1, unchanged: 0, conflict: 0 },
              results: [{ key: 'account_aux/CHART-1/6001010403/BG004', kind: 'account_aux', status: 'changed', auxName: 'Aircraft Type' }]
            }
          };
        }
        if (spec.businessTool === 'ncc_config_apply') {
          applyCalls++;
          return {
            state: 'succeeded', spaceId: 88, executionStopped: true,
            result: { ok: false, stage: 'readback', saves: 1, error: 'Readback timed out' }
          };
        }
        throw new Error('Unexpected tool: ' + spec.businessTool);
      },
      async finish() { return { state: 'succeeded', executionStopped: true }; },
      async recover() { return null; }
    }
  });
  const client = await withClient(t, service, dataDir);
  const begin = await client.callTool({
    name: 'run_begin',
    arguments: { domain_tag: '高级版', requestId: 'fail-run', goal: 'test uncertain apply', url: wbUrl, criteria: [] }
  });
  const runId = begin.structuredContent.data.runId;
  const failedApply = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId, action: 'ncc_config', operation: 'ncc_config_apply',
      args: {
        requestId: 'apply-uncertain-1',
        confirmHost: 'uat.example.test',
        changes: [{
          kind: 'account_aux', pkAccchart: 'CHART-1', accountCode: '6001010403', pkAccasoa: 'SOA-1',
          auxCode: 'BG004', auxPk: 'AUX-AIR', before: { attached: true, isempty: false }, value: { isempty: true }
        }]
      }
    }
  });
  assert.equal(applyCalls, 1, 'must never retry uncertain write');
  assert.equal(failedApply.structuredContent.data.complete, false);
  assert.equal(failedApply.structuredContent.data.results[0].state, 'needs_verification');
  const lines = fs.readFileSync(path.join(dataDir, 'ncc-config-sync', 'apply-uncertain-1.jsonl'), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines[lines.length - 1].state, 'needs_verification');
});

test('ncc_config_snapshot hydrates full >25KB result before saving baseline and returning compact selectResult', async t => {
  const dataDir = tempDir();
  const bigAccounts = Array.from({ length: 300 }, (_, i) => ({
    code: i === 0 ? '6001010403' : `6001${String(i).padStart(6, '0')}`,
    name: `Account ${i} ${'x'.repeat(80)}`,
    pk_accasoa: `SOA-${i}`,
    pk_account: `ACC-${i}`,
    accass: [{ pk_entity: 'AUX-AIR', isempty: true, isnonleafused: false }]
  }));
  const service = createService({
    dataDir,
    waitMs: 5,
    egoAdapter: {
      async run() {
        return {
          state: 'succeeded',
          spaceId: 99,
          executionStopped: true,
          result: {
            ok: true,
            kind: 'account_aux',
            pkAccchart: 'CHART-BIG',
            total: bigAccounts.length,
            auxItems: [{ code: 'BG004', name: 'Aircraft Type', pk_accassitem: 'AUX-AIR' }],
            accounts: bigAccounts,
            selectResult: {
              ok: true,
              count: 1,
              matched: 1,
              accounts: [{ accountCode: '6001010403', pk_accasoa: 'SOA-0', status: 'ok', isempty: true }]
            }
          }
        };
      },
      async finish() { return { state: 'succeeded', executionStopped: true }; },
      async recover() { return null; }
    }
  });
  const client = await withClient(t, service, dataDir);
  const begin = await client.callTool({
    name: 'run_begin',
    arguments: {
      domain_tag: '高级版',
      requestId: 'big-snap-run',
      goal: 'test full result hydration',
      url: 'https://uat.example.test/nccloud/resources/workbench/public/common/main/index.html',
      criteria: []
    }
  });
  const runId = begin.structuredContent.data.runId;
  const snap = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId,
      action: 'ncc_config',
      operation: 'ncc_config_snapshot',
      args: {
        kind: 'account_aux',
        pkAccchart: 'CHART-BIG',
        select: { accountCodes: ['6001010403'], auxCode: 'BG004', expected: { attached: true, isempty: true } }
      }
    }
  });
  assert.equal(snap.isError, undefined);
  assert.equal(snap.structuredContent.data.result.truncated, undefined, 'selectResult response must NOT be truncated');
  assert.equal(snap.structuredContent.data.result.selectResult.matched, 1);
  assert.equal(snap.structuredContent.data.baseline.saved, true);

  const read = await client.callTool({
    name: 'product_tools',
    arguments: {
      runId,
      action: 'ncc_config',
      operation: 'ncc_baseline_read',
      args: { kind: 'account_aux', scopeKey: 'CHART-BIG', codes: ['6001010403'] }
    }
  });
  assert.equal(read.structuredContent.data.found, true);
  assert.equal(read.structuredContent.data.totalRecords, 300, 'full 300 accounts must be persisted in baseline');
  assert.equal(read.structuredContent.data.records[0].pk_accasoa, 'SOA-0');
});

