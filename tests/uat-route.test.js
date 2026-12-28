'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRole, invalidate, ttl } = require('../src/uat-route');
const { withClient } = require('../src/client-context');

const url = 'https://global.yonyoucloud.com/';
const env = { BROWSER_AI_CONFIG_PROFILE: 'Profile 4', BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify({
  baseUrl: new URL(url).origin, tenantId: 'test', userKeys: ['ASP_USER_GMAIL1', 'admin'],
  profiles: { 'Profile 2': { userId: 'emp', userKey: 'ASP_USER_GMAIL1', browserRenew: true },
    'Profile 4': { userId: 'cfg', userKey: 'admin', browserRenew: true } }
}) };
test('role rotation, duplicate sessions, cache invalidation and one shared notice per CAS outage', async () => {
  const entries = new Map();
  let scans = 0;
  const service = {
    store: { transaction: fn => fn(), get: (kind, k) => entries.get(kind + k),
      put: (kind, k, v) => { entries.set(kind + k, v); return v; } },
    begin: () => ({ runId: String(++scans) }),
    browserRun: async () => ({ state: 'succeeded', result: { signedOut: [], assignments: [
      { profileId: 'Profile 4', accountProfileId: 'Profile 2' },
      { profileId: 'Profile 2', accountProfileId: 'Profile 4' }
    ] } }), finish: async () => {}
  };
  await withClient({ env }, async () => {
    const lookup = browserRole => resolveRole(service, { browserRole, url });
    const [employee, admin] = await Promise.all([lookup('employee'), lookup('configuration')]);
    assert.equal(employee.profileId, 'Profile 4');
    assert.equal(admin.profileId, 'Profile 2');
    assert.equal(scans, 1);
    assert.equal(ttl, 43200000);
    const directory = () => [...entries.values()].find(value => value.assignments);
    directory().at -= ttl;
    const next = await lookup('configuration');
    assert.equal(scans, 2);
    invalidate(service, employee);
    await lookup('employee');
    assert.equal(scans, 2);
    invalidate(service, next);
    service.browserRun = async () => ({ state: 'succeeded', result: { assignments: [], signedOut: [] } });
    await assert.rejects(lookup('employee'), { code: 'UAT_ROLE_UNAVAILABLE' });
    const expire = () => { directory().at -= 61000; };
    expire();
    service.browserRun = async () => ({ state: 'succeeded', result: {
      assignments: [], signedOut: ['Profile 2', 'Profile 4']
    } });
    const blocked = await Promise.allSettled([lookup('employee'), lookup('configuration')]);
    assert.deepEqual(blocked.map(b => b.reason.code).sort(), ['UAT_LOGIN_PENDING', 'UAT_ROLE_SIGNED_OUT']);
    const runId = blocked[0].reason.runId;
    assert.equal(scans, 4);
    await assert.rejects(lookup('employee'), { code: 'UAT_LOGIN_PENDING', runId });
    assert.equal(scans, 4);
    expire();
    await assert.rejects(lookup('employee'), { code: 'UAT_LOGIN_PENDING', runId });
    const signedOut = service.browserRun;
    expire();
    service.browserRun = async () => ({ state: 'succeeded', result: { signedOut: [], assignments: [
      { profileId: 'Profile 4', accountProfileId: 'Profile 2' },
      { profileId: 'Profile 2', accountProfileId: 'Profile 2' }
    ] } });
    const recovered = await lookup('employee');
    assert.equal(recovered.profileId, 'Profile 2');
    await assert.rejects(lookup('configuration'), { code: 'UAT_ROLE_UNAVAILABLE' });
    invalidate(service, recovered);
    service.browserRun = signedOut;
    await assert.rejects(lookup('employee'), { code: 'UAT_ROLE_SIGNED_OUT', runId: '7' });
    await assert.rejects(resolveRole(service, { url, browserRole: 'employee', profileId: 'Profile 4' }),
      { code: 'INVALID_ARGUMENT' });
  });
});

test('directory distinguishes visible CAS from unknown identities and retains the array for existing callers', async t => {
  const { discoverProfiles } = require('../src/uat-probe');
  const ids = ['employee', 'wrongTenant', 'cas'];
  const accounts = ids.map(id => ({ id, userId: id }));
  for (const name of ['profiles', 'taskSpace', 'listTaskSpaces']) {
    const original = globalThis[name];
    t.after(() => {
      if (original === undefined) delete globalThis[name];
      else globalThis[name] = original;
    });
  }
  globalThis.profiles = async () => accounts;
  globalThis.listTaskSpaces = async () => ids.map(id => ({ id, profileId: id, ownership: 'agent' }));
  globalThis.taskSpace = async (_, { profileId: id }) => ({
    spaceId: id, finish: async () => {},
    page: () => ({
      goto: async () => {},
      evaluate: (fn, args) => require('node:vm').runInNewContext('(' + fn + ')(args)', {
        args, location: new URL(url),
        document: { querySelector: () => id === 'cas' ? { getClientRects: () => [1] } : null },
        window: { diworkContext: () => ({ userid: id, tenantid: id === 'wrongTenant' ? 'other' : 'test' }) }
      })
    })
  });
  const input = { tenantId: 'test', accounts, requestId: 'directory' };
  const assignments = [{ profileId: 'employee', accountProfileId: 'employee' }];
  assert.deepEqual(await discoverProfiles(input), assignments);
  assert.deepEqual(await discoverProfiles({ ...input, includeStatus: true }), { assignments, signedOut: ['cas'] });
});

test('only an abandoned pre-dispatch reservation can be replaced on fresh CAS evidence', async () => {
  const settings = { ...JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING), file: 'test.env', passwordKey: 'PASS' };
  const old = { state: 'active', sequence: 0, spaceId: null, createdAt: Date.now() };
  const records = { run: old, uatRenewal: { runId: 'empty' } };
  let attempts = 0;
  const service = {
    store: { transaction: fn => fn(), get: kind => records[kind],
      put(kind, key, value) { records[kind] = value; return value; } },
    executions: () => [], begin: () => ({ runId: 'new' }),
    finish: async request => assert.deepEqual(request.keepPages, []),
    browserRun: async request => {
      if (request.purpose === 'execute') {
        assert.equal(records.run.state, 'cancelled');
        attempts++;
      }
      return { state: 'succeeded', result: attempts
        ? { signedOut: [], assignments: [{ profileId: 'Profile 2', accountProfileId: 'Profile 2' }] }
        : { signedOut: ['Profile 2'], assignments: [] } };
    }
  };
  await withClient({ env: { ...env, BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify(settings) } }, async () => {
    const lookup = () => resolveRole(service, { browserRole: 'employee', url });
    await assert.rejects(lookup(), { code: 'UAT_LOGIN_PENDING' });
    old.createdAt -= 61000;
    old.sequence = 1;
    await assert.rejects(lookup(), { code: 'UAT_LOGIN_PENDING' });
    old.sequence = 0;
    records.uatDirectory.at = 0;
    const results = await Promise.all([lookup(), lookup()]);
    assert.deepEqual(results.map(r => r.profileId), ['Profile 2', 'Profile 2']);
    assert.equal(attempts, 1);
  });
});

test('a stale confirmed login can renew after fresh sign-out, not a challenge or unknown result', async () => {
  const settings = { ...JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING), file: 'test.env', passwordKey: 'PASS' };
  let prior = { runId: 'old' }, submissions = 0;
  const step = { state: 'succeeded', executionStopped: true, result: { state: 'renewed' }, finishedAt: Date.now() };
  const service = {
    store: { transaction: fn => fn(), get: kind => kind === 'uatRenewal' ? prior : undefined,
      put(kind, key, value) { if (kind === 'uatRenewal') prior = value; return value; } },
    executions: () => [step], begin: () => ({ runId: 'new' }), finish: async () => {},
    browserRun: async request => {
      if (request.purpose === 'execute') submissions++;
      return { state: 'succeeded', result: submissions
        ? { signedOut: [], assignments: [{ profileId: 'Profile 2', accountProfileId: 'Profile 2' }] }
        : { signedOut: ['Profile 2'], assignments: [] } };
    }
  };
  await withClient({ env: { ...env, BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify(settings) } }, async () => {
    const lookup = () => resolveRole(service, { browserRole: 'employee', url });
    await assert.rejects(lookup(), { code: 'UAT_LOGIN_PENDING' });
    step.finishedAt -= ttl + 1000;
    for (const state of ['failed', 'outcome_unknown']) {
      step.state = state;
      await assert.rejects(lookup(), { code: 'UAT_LOGIN_PENDING' });
    }
    step.state = 'succeeded';
    assert.equal((await lookup()).profileId, 'Profile 2');
    assert.equal(submissions, 1);
  });
});

test('employee renewal is shared, rechecked independently and never replayed on a challenge', async () => {
  const settings = JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING);
  settings.file = 'test.env';
  settings.passwordKey = 'PASS';
  const entries = new Map();
  let count = 0, submissions = 0, verified = false, challenge = false;
  const service = {
    store: { transaction: fn => fn(), get: (kind, k) => entries.get(kind + k),
      put: (kind, k, v) => { entries.set(kind + k, v); return v; } },
    begin: () => ({ runId: String(++count) }),
    finish: async () => {},
    executions: () => [{ state: "failed" }],
    browserRun: async request => {
      if (request.purpose === 'observe') {
        return { state: 'succeeded', result: verified
          ? { signedOut: ['Profile 4'], assignments: [{ profileId: 'Profile 2', accountProfileId: 'Profile 2' }] }
          : { signedOut: ['Profile 2', 'Profile 4'], assignments: [] } };
      }
      submissions++;
      assert.equal(request.memo, false);
      assert.equal(request.args.binding.userId, 'emp');
      if (challenge) return { state: 'failed', error: { code: 'BROWSER_LOGIN_INTERVENTION', message: 'challenge' } };
      verified = true;
      return { state: 'succeeded', result: { state: 'renewed' } };
    }
  };
  await withClient({ env: { ...env, BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify(settings) } }, async () => {
    const lookup = browserRole => resolveRole(service, { browserRole, url });
    await assert.rejects(lookup('configuration'), { code: 'UAT_ROLE_SIGNED_OUT' });
    assert.equal(submissions, 0);
    const [a, b] = await Promise.all([lookup('employee'), lookup('employee')]);
    assert.equal(a.discoveryRunId, '3');
    assert.equal(b.profileId, 'Profile 2');
    assert.equal(submissions, 1);
    invalidate(service, a);
    verified = false;
    challenge = true;
    await assert.rejects(lookup('employee'), { code: 'BROWSER_LOGIN_INTERVENTION' });
    await assert.rejects(lookup('employee'), { code: 'UAT_LOGIN_PENDING' });
    assert.equal(submissions, 2);
  });
});

test('three signed-out accounts renew independently; concurrent requests share each submission', async () => {
  const roles = { employee: 'ASP_USER_GMAIL1', configuration: 'ASP_USER_GMAIL2', yonyou: 'ASP_USER' };
  const settings = JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING);
  settings.file = 'test.env';
  settings.passwordKey = 'PASS';
  settings.userKeys = Object.values(roles);
  settings.profiles['Profile 4'].userKey = roles.configuration;
  settings.profiles['Profile 3'] = { userId: 'third', userKey: roles.yonyou, browserRenew: true };
  const entries = new Map(), submissions = [];
  const profiles = Object.keys(settings.profiles);
  let sequence = 0;
  const service = {
    store: { transaction: fn => fn(), get: (kind, k) => entries.get(kind + k),
      put: (kind, k, v) => { entries.set(kind + k, v); return v; } },
    begin: () => ({ runId: String(++sequence) }),
    finish: async () => {},
    browserRun: async request => {
      if (request.purpose === 'execute') {
        const { binding, userKey } = request.args;
        assert.equal(settings.profiles[binding.profileId].userKey, userKey);
        assert.equal(settings.profiles[binding.profileId].userId, binding.userId);
        submissions.push(binding.profileId);
        return { state: 'succeeded', result: { state: 'renewed' } };
      }
      return { state: 'succeeded', result: {
        signedOut: profiles.filter(id => !submissions.includes(id)),
        assignments: submissions.map(profileId => ({ profileId, accountProfileId: profileId }))
      } };
    }
  };
  await withClient({ env: { ...env, BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify(settings) } }, async () => {
    const lookup = browserRole => resolveRole(service, { browserRole, url });
    const routes = await Promise.all([...Object.keys(roles), 'configuration', 'employee', 'yonyou'].map(lookup));
    assert.deepEqual(submissions.sort(), profiles.sort());
    for (const r of routes) assert.equal(settings.profiles[r.profileId].userKey, roles[r.browserRole]);
  });
});
