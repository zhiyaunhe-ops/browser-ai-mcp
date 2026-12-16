'use strict';

const { readFile } = require('node:fs/promises');
const { parseEnv } = require('node:util');

const site = 'https://global.yonyoucloud.com';
const failure = (code, message) => Object.assign(new Error(message), { code });

// Only non-secret references enter the round. Ego owns its persistent cookies;
// never export the jar, copy a CLI session or replay a previous business action.
function browserBinding(url, profileId, env = process.env) {
  if (!url || !profileId || new URL(url).origin !== site || !env.BROWSER_AI_CLI_LOGIN_BINDING) return;
  const binding = JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING);
  if (binding.baseUrl !== site || !Object.hasOwn(binding.profiles || {}, profileId)) return;
  const account = binding.profiles[profileId];
  if (account.browserRenew !== true) return;
  if (!binding.userKeys?.includes(account.userKey) || !binding.tenantId || !account.userId) {
    throw failure('BROWSER_BINDING_INVALID', 'Browser identity binding is incomplete.');
  }
  return { profileId, userId: account.userId, tenantId: binding.tenantId };
}

// A browser slot can be reassigned. Never infer permission to sign in from its ID.
async function workbenchState({ origin, userId, tenantId, login, allowLater }) {
  if (location.origin !== origin) return 'wrong_site';
  const frame = document.querySelector('iframe#yonbip_login_id');
  if (frame && frame.getClientRects().length) {
    const doc = frame.contentDocument;
    const src = new URL(frame.src, location.href);
    if (src.origin !== origin || src.pathname !== '/cas/login') return 'wrong_site';
    // CAS replaces the frame URL with /cas/ after its login page initializes.
    if (!doc || doc.location.href === 'about:blank') return 'waiting';
    if (doc.location.origin !== origin || !['/cas/', '/cas/login'].includes(doc.location.pathname)) return 'wrong_site';
    const text = (doc.body?.innerText || '').slice(0, 1800);
    if (/滑块|验证码|身份验证|二次验证|安全验证|captcha|two.factor|verification code|verify your identity/i.test(text)) return 'challenge';
    if (/密码错误|密码不正确|账号或密码|invalid credentials|incorrect password|登录失败|验证失败|account locked/i.test(text)) return 'denied';
    const later = doc.querySelector('button#after-modify');
    if (later?.getClientRects().length && /请修改初始密码|change (?:your )?initial password/i.test(text) &&
        /^(以后修改|change later)$/i.test(later.innerText.trim())) {
      if (!allowLater) return 'notice';
      later.click();
      return 'deferred';
    }
    const user = doc.querySelector('input#username'), password = doc.querySelector('input#password[type=password]');
    const button = doc.querySelector('button#submit_btn_login');
    if (![user, password, button].every(e => e?.getClientRects().length)) return 'waiting';
    if (!login) return 'login';
    if (password.value || (user.value && user.value.trim().toLowerCase() !== login.username.toLowerCase())) return 'occupied';
    const win = doc.defaultView;
    const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set;
    for (const [el, value] of [[user, login.username], [password, login.password]]) {
      set.call(el, value);
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
    }
    button.click();
    return 'submitted';
  }
  if (typeof window.diworkContext !== 'function') return 'waiting';
  const ctx = await window.diworkContext();
  if (!ctx?.userid || !ctx.tenantid) return 'waiting';
  return ctx.userid === userId && ctx.tenantid === tenantId ? 'verified' : 'mismatch';
}

async function ensureBrowserSession(task, page, binding) {
  return checkSession(task, page, binding);
}

async function checkSession(task, page, binding, accountLogin) {
  const space = (await globalThis.listTaskSpaces()).find(s => s.id === task.spaceId);
  if (!space || space.profileId !== binding.profileId || space.ownership !== 'agent') {
    throw failure('PROFILE_MISMATCH', 'Browser space does not belong to this agent and profile.');
  }
  let url = await page.url();
  if (url === 'about:blank' || url === 'chrome://new-tab-page/') {
    await page.goto(site + '/');
    url = await page.url();
  }
  const current = new URL(url);
  if (current.origin !== site) throw failure('BROWSER_SITE_MISMATCH', 'Expected the configured workbench origin.');
  if (!['/', '/index.html'].includes(current.pathname)) {
    if (accountLogin) throw failure('BROWSER_SITE_MISMATCH', 'Expected the bound workbench.');
    if (!binding.observeOnlyLogin) return 'existing_page';
    // A designer tab may not expose the workbench context. Check the same
    // profile in a disposable workbench without navigating away from the edit.
    const { discoverProfiles } = require('./uat-probe');
    const matches = await discoverProfiles({ tenantId: binding.tenantId,
      accounts: [{ id: binding.profileId, userId: binding.userId }],
      requestId: 'verify-' + require('node:crypto').randomUUID() });
    if (matches.length !== 1) throw failure('BROWSER_IDENTITY_MISMATCH', 'Role session changed. Start a new role run.');
    return 'reused';
  }
  const expected = { origin: site, userId: binding.userId, tenantId: binding.tenantId };
  const deadline = Date.now() + 20000;
  let submitted = false, deferred = false;
  do {
    let state = await page.evaluate(workbenchState, expected);
    if (state === 'verified') return submitted ? 'renewed' : 'reused';
    if (state === 'login' && !accountLogin) throw failure('UAT_ROLE_SIGNED_OUT',
      'Session expired. Stop this run. Start a fresh run for the original account; never replay a write.');
    if (state === 'login' && !submitted) {
      let file;
      try { file = parseEnv(await readFile(accountLogin.file, 'utf8')); }
      catch { throw failure('BROWSER_BINDING_INVALID', 'Cannot load the configured login binding.'); }
      const username = file[accountLogin.userKey], password = file[accountLogin.passwordKey];
      if (!username || !password) throw failure('BROWSER_BINDING_INVALID', 'Missing bound browser login.');
      submitted = true;
      try { state = await page.evaluate(workbenchState, { ...expected, login: { username, password } }); }
      catch { throw failure('BROWSER_LOGIN_UNCONFIRMED', 'Login submission could not be confirmed. Check this profile before continuing.'); }
    }
    if (state === 'notice' && submitted && !deferred) {
      deferred = true;
      state = await page.evaluate(workbenchState, { ...expected, allowLater: true });
    }
    if (state === 'mismatch') throw failure('BROWSER_IDENTITY_MISMATCH', 'Current browser user or tenant differs from the profile. No account switch.');
    if (state === 'challenge' || state === 'occupied' || state === 'denied') {
      throw failure('BROWSER_LOGIN_INTERVENTION', 'Browser login needs attention: ' + state + '. No further submission.');
    }
    if (state === 'wrong_site') throw failure('BROWSER_SITE_MISMATCH', 'Unexpected login site.');
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw failure('BROWSER_LOGIN_UNCONFIRMED', 'Could not confirm the workbench user and tenant. No business action was dispatched.');
}

// Closing the last profile window can end its session. Keep one idle
// workbench per authorized identity, separate from disposable business runs.
// Existing employee-only hosts omit userKey. New hosts always supply the bound key.
async function ensureEmployeeWorkbench({ binding, file, passwordKey, userKey = 'ASP_USER_GMAIL1' }) {
  if (!['ASP_USER', 'ASP_USER_GMAIL1', 'ASP_USER_GMAIL2'].includes(userKey)) {
    throw failure('BROWSER_BINDING_INVALID', 'Unknown ASP UAT login binding.');
  }
  const { profileId, tenantId, userId } = binding;
  const label = userKey === 'ASP_USER_GMAIL1' ? 'employee' : userKey === 'ASP_USER' ? 'yonyou' : 'configuration';
  const name = 'ASP UAT ' + label + ':' + tenantId + ':' + userId;
  const existing = (await globalThis.listTaskSpaces()).find(s => s.name === name);
  if (existing && (existing.ownership !== 'agent' || existing.pinned || existing.profileId !== profileId)) {
    throw failure('PROFILE_MISMATCH', 'Bound workbench is not available to this agent.');
  }
  const space = existing ? await globalThis.taskSpace(existing.id)
    : await globalThis.taskSpace(name, { profileId });
  const page = space.page('p1');
  if (existing) {
    // A stale document can still report the last user after server expiry.
    const url = new URL(await page.url());
    if (url.origin !== site || !['/', '/index.html'].includes(url.pathname)) {
      throw failure('BROWSER_SITE_MISMATCH', 'Dedicated workbench has navigated away.');
    }
    await page.goto(site + '/');
  }
  const state = await checkSession(space, page, binding, { file, passwordKey, userKey });
  return { state, spaceId: space.spaceId };
}

module.exports = { browserBinding, ensureBrowserSession, ensureEmployeeWorkbench };
