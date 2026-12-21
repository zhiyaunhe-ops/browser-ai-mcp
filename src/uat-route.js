'use strict';

const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { clientEnv } = require('./client-context');
const { browserBinding } = require('./uat-browser-session');

const ttl = 12 * 60 * 60 * 1000;
const site = 'https://global.yonyoucloud.com';
const pending = new WeakMap();

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

// Known account permissions stay attached to the account, not the browser container.
function policy(env, role) {
  const settings = JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING || '{}');
  const slots = Object.keys(settings.profiles || {}).filter(id => browserBinding(site, id, env));
  const candidates = slots.filter(id => role === 'configuration'
    ? id === env.BROWSER_AI_CONFIG_PROFILE
    : (role === 'employee' && settings.profiles[id].userKey === 'ASP_USER_GMAIL1') ||
      (role === 'yonyou' && settings.profiles[id].userKey === 'ASP_USER'));
  if (candidates.length !== 1 || !settings.tenantId) fail('UAT_ROLE_UNBOUND', 'No unique authorized account for this role.');
  const accounts = slots.map(id => ({ id, userId: settings.profiles[id].userId }));
  if (new Set(accounts.map(a => a.userId)).size !== accounts.length) fail('UAT_ROLE_UNBOUND', 'Ambiguous UAT account bindings.');
  const accountProfileId = candidates[0];
  const { userKey } = settings.profiles[accountProfileId];
  const accountLogin = ['ASP_USER', 'ASP_USER_GMAIL1', 'ASP_USER_GMAIL2'].includes(userKey) &&
    settings.file && settings.passwordKey ? {
      binding: browserBinding(site, accountProfileId, env), userKey, file: settings.file, passwordKey: settings.passwordKey
    } : undefined;
  return { accountProfileId, tenantId: settings.tenantId, accounts, accountLogin };
}

async function completeRound(service, request) {
  let step = await service.browserRun(request);
  while (['queued', 'running'].includes(step.state)) {
    await new Promise(resolve => setTimeout(resolve, 300));
    step = (await service.get({ runId: request.runId, executionId: step.executionId, limit: 1 })).executions[0];
  }
  return step;
}

async function discover(service, scope) {
  const requestId = 'uat-directory-' + randomUUID();
  const { runId } = service.begin({ requestId, goal: 'Read UAT profile identities only', url: site + '/', criteria: [] });
  const moduleUrl = pathToFileURL(require.resolve('./uat-probe')).href;
  const code = 'const { discoverProfiles } = await import(' + JSON.stringify(moduleUrl) + '); return discoverProfiles(input);';
  const step = await completeRound(service, { runId, requestId, purpose: 'observe', memo: false, code, timeoutMs: 90000,
    args: { tenantId: scope.tenantId, accounts: scope.accounts, requestId, includeStatus: true } });
  if (step.state !== 'succeeded') fail('UAT_DISCOVERY_FAILED', step.error?.message || step.state);
  await service.finish({ runId, requestId: requestId + '-close', outcome: 'cancelled', keepPages: [], note: 'Directory read only.' });
  return { at: Date.now(), ...step.result, runId, executionId: step.executionId };
}

function saveDirectory(host, key, value) {
  return host.transaction(() => {
    if (value.assignments.length) host.put('uatSignOut', key, {});
    for (const match of value.assignments) host.put('uatRenewal', key + match.accountProfileId, {});
    return host.put('uatDirectory', key, value);
  });
}

// Called inside the reservation transaction after a fresh signed-out probe.
function replaceableRenewal(service, runId, checkedAt) {
  const rounds = service.executions(runId);
  if (!rounds.length) {
    const run = service.store.get('run', runId);
    if (run?.state !== 'active' || run.sequence !== 0 || run.spaceId !== null ||
        !(checkedAt - run.createdAt >= 60000)) return false;
    // Fence a delayed owner before granting a new reservation. browserRun
    // checks the run state in the same transaction that queues an execution.
    service.store.put('run', runId, { ...run, state: 'cancelled', updatedAt: Date.now() });
    return true;
  }
  const [step] = rounds;
  return rounds.length === 1 && step.state === 'succeeded' && step.executionStopped === true &&
    ['renewed', 'reused'].includes(step.result?.state) && Number.isFinite(step.finishedAt) &&
    checkedAt - step.finishedAt >= ttl;
}

async function renew(service, scope, key, checkedAt) {
  const host = service.store;
  const id = key + scope.accountProfileId;
  const requestId = 'uat-account-' + randomUUID();
  const runId = host.transaction(() => {
    const previous = host.get('uatRenewal', id);
    if (previous?.runId && !replaceableRenewal(service, previous.runId, checkedAt)) throw Object.assign(new Error(
      'Account renewal already attempted. Inspect the original run; do not resubmit or prompt again.'),
      { code: 'UAT_LOGIN_PENDING', runId: previous.runId });
    const run = service.begin({ requestId, goal: 'Restore the dedicated UAT ' + scope.accountLogin.userKey + ' workbench', url: site + '/', criteria: [] });
    host.put('uatRenewal', id, { runId: run.runId });
    return run.runId;
  });
  const moduleUrl = pathToFileURL(require.resolve('./uat-browser-session')).href;
  const code = 'const { ensureEmployeeWorkbench } = await import(' + JSON.stringify(moduleUrl) + '); return ensureEmployeeWorkbench(input);';
  const step = await completeRound(service, { runId, requestId, purpose: 'execute', memo: false,
    timeoutMs: 60000, args: scope.accountLogin, code });
  if (step.state !== 'succeeded') throw Object.assign(new Error(step.error?.message || step.state),
    { code: step.error?.code || 'BROWSER_LOGIN_UNCONFIRMED', runId });
  await service.finish({ runId, requestId: requestId + '-close', outcome: 'cancelled', keepPages: [], note: 'Session only; no business action.' });
  // A successful callback alone does not establish that a new space can use the cookie.
  const checked = saveDirectory(host, key, await discover(service, scope));
  if (!checked.assignments.some(a => a.accountProfileId === scope.accountProfileId)) {
    throw Object.assign(new Error('Account identity was not confirmed in an independent space. Do not retry.'),
      { code: 'BROWSER_LOGIN_UNCONFIRMED', runId });
  }
  return checked;
}

async function resolveRole(service, args) {
  if (!args.browserRole) return args;
  if (new URL(args.url).origin !== site || args.profileId || args.continueFromRunId)
    fail('INVALID_ARGUMENT', 'Use a new UAT role run without a pinned profile.');
  const scope = policy(clientEnv(), args.browserRole);
  const key = JSON.stringify([2, scope.tenantId, scope.accounts]);
  const host = service.store;
  const saved = host.get('uatDirectory', key);
  let directory = saved;
  const found = saved?.assignments?.some(a => a.accountProfileId === scope.accountProfileId);
  // A missing role may have just signed in. Share brief misses, not a 12-hour negative cache.
  const maxAge = found && !scope.accountLogin ? ttl : 60000;
  let active = pending.get(host);
  if (!active) pending.set(host, active = new Map());
  if (!saved || saved.at > Date.now() || Date.now() - saved.at >= maxAge) {
    if (!active.has(key)) {
      active.set(key, discover(service, scope)
        .then(value => saveDirectory(host, key, value))
        .finally(() => active.delete(key)));
    }
    directory = await active.get(key);
  }
  if (scope.accountLogin && directory.signedOut.includes(scope.accountProfileId) &&
      !directory.assignments.some(a => a.accountProfileId === scope.accountProfileId)) {
    const id = key + scope.accountProfileId;
    if (!active.has(id)) active.set(id, renew(service, scope, key, directory.at).finally(() => active.delete(id)));
    directory = await active.get(id);
  }
  const matches = directory.assignments.filter(a => a.accountProfileId === scope.accountProfileId);
  if (!matches.length) {
    const allOut = scope.accounts.every(a => directory.signedOut.includes(a.id));
    if (!allOut) fail('UAT_ROLE_UNAVAILABLE', 'No verified ' + args.browserRole +
      ' identity in the authorized tenant. Check the directory evidence, not a user login. Discovery: ' + directory.runId);
    const incident = host.transaction(() => {
      const previous = host.get('uatSignOut', key);
      if (previous?.runId) return { ...previous, repeated: true };
      return host.put('uatSignOut', key, { runId: directory.runId });
    });
    throw Object.assign(new Error(incident.repeated
      ? 'Shared UAT sign-out already reported. Pause this page task; do not prompt again or retry login.'
      : 'All authorized UAT profiles show CAS. Report once across tasks; pause page work until the session is restored.'),
      { code: incident.repeated ? 'UAT_LOGIN_PENDING' : 'UAT_ROLE_SIGNED_OUT', runId: incident.runId });
  }
  // A second space with the same verified user and tenant is not a second identity.
  const match = matches.find(a => a.profileId === scope.accountProfileId) || matches[0];
  return { ...args, profileId: match.profileId, accountProfileId: scope.accountProfileId,
    roleCheckedAt: directory.at, discoveryRunId: directory.runId };
}

function invalidate(service, run) {
  if (!run?.browserRole) return;
  const scope = policy(clientEnv(), run.browserRole);
  const key = JSON.stringify([2, scope.tenantId, scope.accounts]);
  const current = service.store.get('uatDirectory', key);
  if (current?.runId === run.discoveryRunId) service.store.put('uatDirectory', key, { at: 0 });
}

module.exports = { policy, resolveRole, invalidate, ttl };
