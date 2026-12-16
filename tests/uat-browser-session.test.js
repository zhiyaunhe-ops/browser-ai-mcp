'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { browserBinding, ensureBrowserSession } = require('../src/uat-browser-session');
const { cliFailure } = require('../src/cli-error');

const origin = 'https://global.yonyoucloud.com';
const profileId = 'Profile 4';
function scope(file, enabled = true) {
  return { BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify({ baseUrl: origin, tenantId: 'tenant', file,
    passwordKey: 'PASS', userKeys: ['USER'], profiles: {
      [profileId]: { userId: 'expected', userKey: 'USER', browserRenew: enabled }
    } }) };
}

function fixture(t) {
  const previous = globalThis.listTaskSpaces;
  globalThis.listTaskSpaces = async () => [{ id: 7, ownership: 'agent', profileId }];
  t.after(() => { globalThis.listTaskSpaces = previous; });
  const local = { origin, href: origin + '/', pathname: '/' };
  const state = { user: 'expected', tenant: 'tenant', visible: false, submits: 0, later: 0 };
  const window = { diworkContext: () => ({ userid: state.user, tenantid: state.tenant }) };
  class Input {
    set value(value) { this.text = value; }
    get value() { return this.text || ''; }
    getClientRects() { return [1]; }
    dispatchEvent() {}
  }
  const username = new Input(), password = new Input();
  const controls = { 'input#username': username, 'input#password[type=password]': password,
    'button#submit_btn_login': { getClientRects: () => [1], click() {
      assert.equal(username.value, 'fixture-user');
      assert.equal(password.value, 'fixture-data');
      state.submits++;
      state.notice = true;
      frame.contentDocument.body.innerText = '请修改初始密码';
    } },
    'button#after-modify': { getClientRects: () => state.notice ? [1] : [], innerText: '以后修改',
      click() { state.visible = false; state.later++; } }
  };
  const frame = { getClientRects: () => state.visible ? [1] : [], src: origin + '/cas/login',
    contentDocument: { body: { innerText: '登录' }, location: { ...local, pathname: '/cas/' },
      defaultView: { HTMLInputElement: Input, Event }, querySelector: s => controls[s] } };
  const document = { querySelector: s => s === 'iframe#yonbip_login_id' ? frame : null };
  const page = { url: async () => local.href, evaluate: (fn, arg) =>
    vm.runInNewContext('(' + fn.toString() + ')(arg)', { window, document, location: local, arg, URL }) };
  const run = file => ensureBrowserSession({ spaceId: 7 }, page, browserBinding(origin, profileId, scope(file)));
  return { state, frame, run, page, local };
}

test('Ego internal new tab opens the bound site; unrelated pages remain untouched', async t => {
  const { run, page, local } = fixture(t);
  const visits = [];
  page.goto = async url => { visits.push(url); local.href = url; };
  local.href = 'chrome://new-tab-page/';
  assert.equal(await run('missing'), 'reused');
  local.href = 'https://new-tab-page/';
  await assert.rejects(run('missing'), { code: 'BROWSER_SITE_MISMATCH' });
  assert.deepEqual(visits, [origin + '/']);
});

test('browser identity checking is opt-in and requires the exact site and profile', () => {
  assert.equal(browserBinding(origin + '.example.test', profileId, scope('missing')), undefined);
  assert.equal(browserBinding(origin, 'Profile 2', scope('missing')), undefined);
  assert.equal(browserBinding(origin, profileId, scope('missing', false)), undefined);
});

test('reuse does not load credentials; reject mismatched user, tenant or frame before sign-in', async t => {
  const { run, state, frame } = fixture(t);
  assert.equal(await run('missing'), 'reused');
  state.user = 'different';
  await assert.rejects(run('missing'), { code: 'BROWSER_IDENTITY_MISMATCH' });
  state.user = 'expected';
  state.tenant = 'wrong';
  await assert.rejects(run('missing'), { code: 'BROWSER_IDENTITY_MISMATCH' });
  state.visible = true;
  frame.src = 'https://example.test/cas/login';
  await assert.rejects(run('missing'), { code: 'BROWSER_SITE_MISMATCH' });
  frame.src = origin + '/cas/login';
  frame.contentDocument.body.innerText = '需要二次验证';
  await assert.rejects(run('missing'), { code: 'BROWSER_LOGIN_INTERVENTION' });
  assert.equal(state.submits, 0);
});

test('signed-out pinned and role runs stop without submitting or dismissing CAS', async t => {
  const { state, page } = fixture(t);
  state.visible = true;
  const binding = browserBinding(origin, profileId, scope('missing'));
  for (const options of [binding, { ...binding, observeOnlyLogin: true }]) {
    await assert.rejects(ensureBrowserSession({ spaceId: 7 }, page, options), { code: 'UAT_ROLE_SIGNED_OUT' });
  }
  assert.equal(state.submits, 0);
  assert.equal(state.later, 0);
});

test('CLI reports a vetted protocol cause without including credential or URL values', () => {
  const err = cliFailure('bip-cli', ['system', 'login', 'password'], { stderr: 'TRANSPORT_ERROR: Invalid URL: private' });
  assert.equal(err.cli.reason, 'TRANSPORT_ERROR');
  assert.match(err.message, /Invalid URL/);
  assert.doesNotMatch(JSON.stringify(err), /private/);
  assert.equal(err.sessionExpired, false);
});

for (const userKey of ['ASP_USER', 'ASP_USER_GMAIL1', 'ASP_USER_GMAIL2']) {
  test(userKey + ' signs in only with its bound username and reuses its own cookie', async t => {
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const { ensureEmployeeWorkbench } = require('../src/uat-browser-session');
    const { state, page, frame } = fixture(t);
    const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'profile-uat-'));
    const file = path.join(dir, '.env');
    const previous = globalThis.taskSpace;
    t.after(async () => {
      globalThis.taskSpace = previous;
      await fs.rm(dir, { recursive: true });
    });
    await fs.writeFile(file, userKey + '=fixture-user\nPASS=fixture-data\n');
    const binding = browserBinding(origin, profileId, scope(file));

    globalThis.taskSpace = async (_, options) => {
      assert.equal(options.profileId, profileId);
      return { spaceId: 7, page: () => page };
    };
    const login = () => ensureEmployeeWorkbench({ userKey, binding, file, passwordKey: 'PASS' });
    state.visible = true;
    assert.equal((await login()).state, 'renewed');
    assert.equal((await login()).state, 'reused');
    state.user = 'someone-else';
    await assert.rejects(login(), { code: 'BROWSER_IDENTITY_MISMATCH' });
    state.visible = true;
    frame.contentDocument.body.innerText = '需要二次验证';
    await assert.rejects(login(), { code: 'BROWSER_LOGIN_INTERVENTION' });
    assert.equal(state.submits, 1);
  });
}
