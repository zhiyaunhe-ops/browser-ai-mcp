'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const origin = 'https://test.example';
const workbench = new URL('/nccloud/resources/workbench/public/common/main/index.html#/?page=AA-AA_list-1', origin);
const portal = new URL(workbench.href.replace('/nccloud/', '/yonbip/'));
const visible = { getClientRects: () => [{}] };

function fakePage(root) {
  const document = { querySelector: () => ({ ...visible, contentDocument: root,
    ownerDocument: { defaultView: root.defaultView } }) };
  return { url: async () => portal.href, evaluate: async (fn, input) => {
    const result = await vm.runInNewContext('(' + fn + ')(input)', {
      document, location: portal, input, URLSearchParams, CSS: { escape: key => key }
    });
    return result && structuredClone(result);
  } };
}

test('Advanced session checks the bound origin, active identity and source without submitting on mismatch', async t => {
  const { openUat, checkUat } = await import('../scripts/ncc-session.mjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ncc-portal-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'source.env');
  const secret = randomUUID();
  fs.writeFileSync(file, ['ASP_BIP_UAT_URL=' + origin, 'ASP_BIP_TENANT=Demo', 'ASP_BIP_UAT_USER=reader',
    'ASP_BIP_UAT_PASSWORD=' + secret].join('\n'));
  const input = { file, runUrl: origin };
  const session = { userCode: 'reader', groupId: 'group', datasource: 'demo20260101' };
  const root = { body: {}, location: workbench, querySelectorAll: () => [],
    defaultView: { getComputedStyle: () => ({ visibility: 'visible' }),
      'nc-lightapp-front': { getBusinessInfo: () => session } } };
  root.querySelector = key => key === '.user-name' ? null : { ...visible, ownerDocument: root };
  const page = fakePage(root);
  const success = await checkUat(page, input);
  assert.deepEqual(success, { ok: true, state: 'verified', submitted: false });
  const home = new Set(['.nc-workbench-all-bench .bench-item.active .bench-name', '.global-search-wrapper .search-input']);
  root.querySelector = key => home.has(key) ? { ...visible, ownerDocument: root, innerText: 'Operations' } : null;
  assert.deepEqual(await openUat(page, { ...input, timeoutMs: 0 }), success);
  session.groupId = '';
  assert.deepEqual(await checkUat(page, { ...input, timeoutMs: 0 }),
    { ok: false, state: 'unconfirmed', submitted: false });
  session.groupId = 'group';
  session.datasource = 'demo-other';
  assert.equal((await openUat(page, input)).state, 'wrong_tenant');
  session.datasource = 'demo';
  session.userCode = 'different';
  assert.equal((await openUat(page, input)).state, 'wrong_user');
  await assert.rejects(openUat(page, { file, runUrl: 'https://other.example' }), { code: 'BROWSER_SITE_MISMATCH' });
  let submissions = 0;
  const form = { url: async () => origin, async evaluate(_, args) {
    if (args.password) { submissions++; return 'submitted'; }
    return submissions ? 'denied' : 'login';
  } };
  assert.equal((await checkUat(form, input)).state, 'login');
  assert.equal(submissions, 0);
  const denied = await openUat(form, input);
  assert.equal(denied.state, 'denied');
  assert.equal(submissions, 1);
  assert.ok(!JSON.stringify(denied).includes(secret));
});

test('workbench reader ignores inactive tabs, rejects duplicate visible frames, and never types into a stale route', async () => {
  const { inspectPage, queryList } = await import('../scripts/ncc-core.mjs');
  const doc = { location: new URL('/nccloud/resources/customer/index.html', origin),
    title: '客户-集团', defaultView: {}, body: { innerText: '共 1,234 条' },
    querySelector: () => null, querySelectorAll: () => [] };
  const frames = [{ getClientRects: () => [], contentDocument: { title: '旧页签' } }, { ...visible, contentDocument: doc }];
  const root = { location: workbench, body: {}, defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) },
    querySelector: () => ({ innerText: doc.title }), querySelectorAll: s => s === '#mainiframe' ? frames : [] };
  for (const frame of frames) frame.ownerDocument = root;
  const page = fakePage(root);
  const input = { runUrl: origin, waitReady: false };
  const state = await inspectPage(page, input);
  assert.deepEqual(state.frames, ['#forwardFrame', '#mainiframe']);
  assert.equal(state.total, 1234);
  assert.equal(state.nodeKey, 'AA-AA_list-1');
  assert.equal(state.title, doc.title);
  const stale = await queryList(page, { ...input, nodeKey: 'BB-BB_list-2', fields: { code: 'x' } }, { runSteps: assert.fail });
  assert.equal(stale.reason, 'wrong_node');
  frames.push({ ...visible, contentDocument: doc });
  assert.equal((await inspectPage(page, input)).reason, 'ambiguous_frame');
});

test('repeated WUI queries ignore a stale empty notice and submit only once', async () => {
  const { queryList } = await import('../scripts/ncc-core.mjs');
  let clicks = 0, dismissed = 0;
  const root = { location: workbench, body: {}, defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) } };
  const item = extra => ({ ...visible, ownerDocument: root, ...extra });
  const input = item({ value: '', closest: () => ({ getAttribute: () => 'input' }) });
  const button = item({ closest: () => null, click() { clicks++; } });
  const close = item({ click() { dismissed++; } });
  const old = item({ innerText: '未查询出符合条件的数据', querySelector: () => close });
  const current = item({ innerText: '查询成功，共2条' });
  let clearing = true;
  const doc = { body: {}, querySelectorAll(selector) {
    if (selector.startsWith('.search-item-wrap')) return [input];
    if (selector.endsWith('.toast-modal')) {
      if (!dismissed) return [old];
      if (clearing) { clearing = false; return [old]; }
      return clicks ? [current] : [];
    }
    if (selector.startsWith('.search-button')) return [button];
    if (selector === '.wui-pagination') return [item({ innerText: '共2条' })];
    return [item({}), item({})];
  }};
  root.querySelectorAll = () => [item({ contentDocument: doc })];
  const query = await queryList(fakePage(root), { runUrl: origin, nodeKey: 'AA-AA_list-1', fields: { code: '' } },
    { runSteps: async () => ({ ok: true }) });
  assert.equal(clicks, 1);
  assert.equal(dismissed, 1);
  assert.equal(query.total, 2);
});

test('FX readback needs the same request, an active business scope and evidence of an empty result', async () => {
  const { readFx } = await import('../scripts/ncc-fx.mjs');
  const form = { ready: true, queried: true, status: 200, lastQuery: 20, nodeKey: '20080EPG-page' };
  const page = { url: () => workbench.href, evaluate(fn) {
    return fn.name === 'panel' ? form : { ok: true, nodeKey: form.nodeKey, emptyState: true,
      hasFrameAjax: true, tables: [{ visibleRows: 0 }] };
  } };
  const input = { runUrl: origin, view: 'detail', side: 'ap', queryStamp: 20 };
  assert.equal((await readFx(page, input)).verified, false);
  form.feedback = '未查询出符合条件的数据';
  assert.equal((await readFx(page, input)).total, 0);
  form.lastQuery++;
  assert.equal((await readFx(page, input)).verified, false);
  form.ready = false;
  assert.equal((await readFx(page, { ...input, queryStamp: 21 })).verified, false);
});
