import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

// Executed by Ego, not in the MCP request handler. Only the binding reference
// crosses the round boundary; neither credentials nor form values are receipts.
async function bindingFor({ file, runUrl }) {
  let env, site;
  try {
    env = parseEnv(await readFile(file, 'utf8'));
    site = new URL(env.ASP_BIP_UAT_URL);
  } catch {
    throw Object.assign(new Error('Missing Advanced UAT environment binding.'), { code: 'BROWSER_BINDING_INVALID' });
  }
  const tenant = env.ASP_BIP_TENANT;
  const username = env.ASP_BIP_UAT_USER;
  const password = env.ASP_BIP_UAT_PASSWORD;
  if (!tenant || !username || !password || site.username || site.password || !/^https?:$/.test(site.protocol)) {
    throw Object.assign(new Error('Incomplete Advanced UAT binding.'), { code: 'BROWSER_BINDING_INVALID' });
  }
  if (new URL(runUrl).origin !== site.origin) {
    throw Object.assign(new Error('Run does not target the configured Advanced UAT.'), { code: 'BROWSER_SITE_MISMATCH' });
  }
  return { site, tenant, username, password };
}

function portalState({ origin, tenant, username, password, discover }) {
  const visible = el => !!el?.getClientRects().length && el.ownerDocument.defaultView.getComputedStyle(el).visibility === 'visible';
  if (location.origin !== origin) return 'wrong_site';
  const frame = document.querySelector('iframe#forwardFrame');
  const doc = frame ? frame.contentDocument : document;
  if (!doc?.body || doc.location.href === 'about:blank' || (frame && !visible(frame))) return 'loading';
  if (doc.location.origin !== origin) return 'wrong_site';
  const login = '/nccloud/resources/uap/rbac/login/main/index.html';
  if (doc.location.pathname === login) {
    if (discover) return 'login';
    if (frame && location.pathname !== login.replace('/nccloud/', '/yonbip/')) return 'wrong_site';
    const text = doc.body.innerText;
    if ([...doc.querySelectorAll('#factorrangImg,#randCode')].some(visible) ||
        /验证码|二次验证|安全验证|身份验证|captcha|verification code|two.factor/i.test(text)) return 'challenge';
    if (/密码错误|密码不正确|登录失败|锁定|账号或密码|invalid credentials|incorrect password|account locked/i.test(text)) return 'denied';
    const user = doc.querySelector('input#username');
    const pass = doc.querySelector('input#password[type=password]');
    const submit = doc.querySelector('button.login-button.submit');
    const source = doc.querySelector('.login-panel-input .login-select-showname');
    if (![user, pass, submit, source].every(visible) || !source.innerText.trim()) return 'loading';
    if (source.innerText.trim() !== tenant) return 'wrong_tenant';
    // A remembered name on a signed-out form is not the current identity.
    // Never replace a password or an in-progress edit.
    if (pass.value || doc.activeElement === pass || (user.value && user.value.trim() !== username &&
        (doc.activeElement === user || !doc.querySelector('.login-check.is-checked')))) return 'occupied';
    if (!password) return 'login';
    if (submit.disabled || user.disabled || pass.disabled || user.readOnly || pass.readOnly) return 'unavailable';
    const win = doc.defaultView;
    const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set;
    for (const [el, value] of [[user, username], [pass, password]]) {
      set.call(el, value);
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
    }
    if (user.value !== username || pass.value !== password) return 'unconfirmed';
    submit.click();
    return 'submitted';
  }
  if (doc.location.pathname === '/nccloud/resources/workbench/public/common/main/index.html') {
    const app = doc.defaultView['nc-lightapp-front'];
    const user = doc.querySelector('.user-name');
    // The home layout can show only the active workbench. Its label is
    // a readiness signal, never the signed-in identity.
    const tab = doc.querySelector('.tab-wrapper-actived .tab-text');
    const dialogs = [...doc.querySelectorAll('.u-modal, .wui-modal, .nc-modal, [role=dialog]')].filter(visible);
    if (dialogs.some(el => /会话已失效|请重新登录|用户未登录|session expired/i.test(el.innerText))) return 'expired';
    if (!visible(user) && !visible(tab) &&
        !visible(doc.querySelector('.nc-workbench-all-bench .bench-item.active .bench-name'))) return 'loading';
    if (!visible(doc.querySelector('.global-search-wrapper .search-input'))) return 'loading';
    const info = app?.getBusinessInfo?.();
    if (!info?.userCode || !info.datasource || !info.groupId) return 'loading';
    // A restored data source may carry a YYYYMMDD suffix after its login label.
    const source = String(info.datasource);
    if (discover) {
      if (visible(user) && !user.innerText.includes(info.userCode)) return 'loading';
      return { user: String(info.userCode), userId: String(info.userCode), tenant: source };
    }
    const suffix = source.slice(tenant.length);
    if (source.slice(0, tenant.length).toUpperCase() !== tenant.toUpperCase() ||
        (suffix && !/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(suffix))) return 'wrong_tenant';
    if (info.userCode !== username) return 'wrong_user';
    if (visible(user) && !user.innerText.includes(info.userCode)) return 'loading';
    return 'verified';
  }
  return 'loading';
}

async function session(page, input, signIn) {
  const { site, tenant, username, password } = await bindingFor(input);
  const current = await page.url();
  if (current === 'about:blank' || current === 'chrome://new-tab-page/') {
    await page.goto(site.href);
  }
  const expected = { origin: site.origin, tenant, username };
  const deadline = Date.now() + (input.timeoutMs ?? 20000);
  let submitted = false;
  do {
    let state = await page.evaluate(portalState, expected);
    if (state === 'login' && signIn && !submitted) {
      try {
        state = await page.evaluate(portalState, { ...expected, password });
      } catch {
        return { ok: false, state: 'unconfirmed', next: 'ncc_session_check' };
      }
      submitted = state === 'submitted';
    }
    if (state === 'verified') return { ok: true, state, submitted };
    if (state !== 'loading' && !(submitted && ['login', 'occupied', 'submitted'].includes(state))) {
      return { ok: false, state, submitted };
    }
    await delay(200);
  } while (Date.now() < deadline);
  return { ok: false, state: 'unconfirmed', submitted, ...(signIn ? { next: 'ncc_session_check' } : {}) };
}

export const openUat = (page, input) => session(page, input, true);
export const checkUat = (page, input) => session(page, input, false);

export { portalState };
