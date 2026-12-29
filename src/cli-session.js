'use strict';

const { clientEnv } = require('./client-context');

const path = require('node:path');
const { homedir } = require('node:os');
const { normalizeProfileId } = require('./ego');
const { passwordLoginArgs } = require('./cli-login-env');

const endpoint = value => value.replace(/\/+$/, '');
const problem = (code, message) => Object.assign(new Error(message), { code });
const listArgs = ['system', 'session', 'list', '--format', 'json'];

function managed(env) {
  return Boolean((env.BROWSER_RELAY_PROXY_BASE_URL && env.BROWSER_RELAY_PROXY_SESSION_ID) ||
    (env.EDGE_HTTP_PROXY_URL && env.YONYOU_BRIDGE_TOKEN) ||
    (env.YONCODE_VER ? env.BIP_CLI_YONCODE_AUTO_LOGIN === '1' : env.YONCLAW_REQ_PROXY_BASE_URL));
}

function option(argv, flag) {
  let value;
  for (const [i, arg] of argv.entries()) {
    if (arg !== flag && !arg.startsWith(flag + '=')) continue;
    const next = arg === flag ? argv[i + 1] : arg.slice(flag.length + 1);
    if (value || !next || next.startsWith('-')) throw problem('INVALID_ARGUMENT', 'Supply one valid ' + flag + '.');
    value = next;
  }
  return value;
}

function profileFor(a, service) {
  const pinned = a.runId && service.run(a.runId).profileId;
  const requested = normalizeProfileId(a.profileId);
  if (pinned && requested && pinned !== requested) throw problem('PROFILE_MISMATCH', 'Profile differs from the run.');
  return requested || pinned;
}

// Use a private CLI store for each bound identity. Login also changes the CLI
// default, so never log a profile into the shared desktop store.
function createSessionRouter(service, invoke, env = clientEnv()) {
  const checking = new Map();
  async function verify(binding, account, profileId, isolated) {
    const dir = path.join(homedir(), '.browser-ai', 'cli-profiles', encodeURIComponent(profileId));
    const call = args => invoke('bip-cli', args, dir);
    async function find() {
      const { sessions } = await call(listArgs);
      if (!Array.isArray(sessions)) throw problem('CLI_SESSION_INVALID', 'CLI session list unavailable.');
      if (!sessions.length) return;
      const [s] = sessions;
      if (sessions.length !== 1 || (isolated && !s.isDefault) || !s.sessionId || s.userId !== account.userId ||
          s.tenantId !== binding.tenantId || endpoint(s.baseUrl) !== binding.baseUrl) {
        throw problem('SESSION_MISMATCH', 'Profile store does not match the configured account, site and tenant.');
      }
      return s;
    }
    async function check(s, directory) {
      const identity = await invoke('bip-cli', ['whoami', '--format', 'json', '--session-id', s.sessionId], directory);
      if (identity?.tenantid !== binding.tenantId || identity.userid !== account.userId) {
        throw problem('CLI_IDENTITY_MISMATCH', 'CLI returned a different tenant or user. No business command was sent.');
      }
      return { ...s, dir: directory, identity, profileId };
    }
    const local = await find();
    let existing = local;
    if (!local && !isolated) {
      const { sessions } = await invoke('bip-cli', listArgs);
      existing = sessions.find(s => s.sessionId && s.userId === account.userId &&
        s.tenantId === binding.tenantId && endpoint(s.baseUrl) === binding.baseUrl);
    }
    if (existing) {
      try { return await check(existing, local ? dir : undefined); }
      catch (err) { if (!err.sessionExpired) throw err; }
    }
    if (account.renew !== true) {
      const message = account.browserRenew
        ? '该身份的 CLI 续登已暂停。可用同一 Profile 的 browser_run 核对页面；不要换账号或重复登录。'
        : '该 Profile 的 CLI 会话缺失或已过期，需授权该账号续登。';
      throw problem('CLI_LOGIN_REQUIRED', message);
    }
    const receipt = await call(await passwordLoginArgs(binding, account));
    if (receipt?.validated !== true || !receipt.baseUrl || receipt.tenantId !== binding.tenantId || endpoint(receipt.baseUrl) !== binding.baseUrl) {
      throw problem('CLI_LOGIN_UNVERIFIED', 'CLI 登录未确认站点和租户，未执行业务命令。');
    }
    const fresh = await find();
    if (!fresh || receipt.sessionId !== fresh.sessionId) throw problem('SESSION_MISMATCH', 'Cannot confirm renewed CLI session.');
    return check(fresh, dir);
  }

  async function bound(a) {
    const physical = profileFor(a, service);
    const profile = (a.runId && service.run(a.runId).accountProfileId) || physical;
    const binding = JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING || '{}');
    if (!binding.profiles) {
      if (profile) throw problem('CLI_PROFILE_REQUIRED', '该客户端未配置 Profile 与 CLI 账号的对应关系。');
      return;
    }
    const site = a.runId && new URL(service.run(a.runId).url).origin;
    if (site && site !== binding.baseUrl && !profile && !a.sessionId) {
      if (!a.baseUrl || endpoint(a.baseUrl) !== site) throw problem('SESSION_MISMATCH', 'Specify the session for this site.');
      return;
    }
    let profileId = profile;
    if (a.sessionId) {
      const { sessions } = await invoke('bip-cli', listArgs);
      const s = sessions.find(row => row.sessionId === a.sessionId);
      if (!s) throw problem('SESSION_NOT_FOUND', 'No session matches the selected environment.');
      if (endpoint(s.baseUrl) !== binding.baseUrl || s.tenantId !== binding.tenantId) {
        if (profile || site === binding.baseUrl || (site && site !== endpoint(s.baseUrl))) throw problem('SESSION_MISMATCH', 'Session is outside the run environment.');
        return;
      }
      const owner = Object.keys(binding.profiles).find(key => binding.profiles[key].userId === s.userId);
      if (profile && owner !== profile) throw problem('SESSION_MISMATCH', 'Requested session does not belong to the run profile.');
      profileId = owner;
    }
    if (!profileId && !a.sessionId && !site && a.baseUrl && endpoint(a.baseUrl) !== binding.baseUrl) return;
    if (!profileId || !Object.hasOwn(binding.profiles, profileId)) {
      throw problem('CLI_PROFILE_REQUIRED', '请指定已绑定的实际 profileId 或明确的 sessionId，不使用默认账号。');
    }
    const account = binding.profiles[profileId];
    if (!account?.userId || !binding.userKeys?.includes(account.userKey) || !binding.tenantId ||
        !/^https:\/\//.test(binding.baseUrl) || /^\.{1,2}$/.test(profileId)) {
      throw problem('CLI_BINDING_INVALID', 'Invalid CLI profile binding.');
    }
    if ((site && site !== binding.baseUrl) || (a.baseUrl && endpoint(a.baseUrl) !== binding.baseUrl) ||
        (a.targetTenantId && a.targetTenantId !== binding.tenantId)) {
      throw problem('SESSION_MISMATCH', 'Requested site or tenant differs from the CLI profile.');
    }
    if (managed(env)) throw problem('MANAGED_SESSION', '宿主管理登录，不能切换到本地 Profile。');
    // Workflow subprocesses have no --session-id option and require an isolated store.
    function start() {
      const pending = verify(binding, account, profileId, a.isolated).finally(() => checking.delete(profileId));
      checking.set(profileId, pending);
      return pending;
    }
    let selected = await (checking.get(profileId) || start());
    if (a.isolated && !selected.dir) selected = await (checking.get(profileId) || start());
    if (a.sessionId && selected.sessionId !== a.sessionId) throw problem('SESSION_MISMATCH', 'Requested session differs from verified session.');
    return selected;
  }
  return bound;
}

module.exports = { createSessionRouter, managed, option, profileFor };
