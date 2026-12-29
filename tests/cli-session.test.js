'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { registerYonbuilder, registerFormula } = require('../src/yonbuilder');
const { productCatalog } = require('../src/product-catalog');
const { cliFailure } = require('../src/cli-error');
const { managed } = require('../src/cli-session');
const { loginEnv } = require('../src/cli-login-env');

const baseUrl = 'https://example.test';
const actor = { userId: 'a', tenantId: 't', baseUrl, sessionId: 'session-a' };
const other = { ...actor, userId: 'b', sessionId: 'session-b', isDefault: true };
const field = { microservice: 'm', bill: 'b', template: 't', field: 'f' };

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bound-cli-'));
  const file = join(dir, 'accounts');
  await writeFile(file, 'A=a@example.test\nB=b@example.test\nPW=fixture\n');
  const binding = { baseUrl, tenantId: 't', userKeys: ['A', 'B'], passwordKey: 'PW', variable: 'BOUND_PWD', file,
    profiles: { 'Profile 4': { userId: 'a', userKey: 'A', renew: true }, 'Profile 2': { userId: 'b', userKey: 'B' } } };
  const saved = process.env.BROWSER_AI_CLI_LOGIN_BINDING;
  process.env.BROWSER_AI_CLI_LOGIN_BINDING = JSON.stringify(binding);
  t.after(async () => {
    if (saved === undefined) delete process.env.BROWSER_AI_CLI_LOGIN_BINDING;
    else process.env.BROWSER_AI_CLI_LOGIN_BINDING = saved;
    await rm(dir, { recursive: true, force: true });
  });
  const state = { verified: false, logins: 0, calls: [], browser: [], identity: 'a' };
  const service = { yoncodeCleanup: true, run: id => ({ domain_tag: '超级版和旗舰版', url: baseUrl + '/app',
    ...(id === 'routed' ? { profileId: 'Profile 2', accountProfileId: 'Profile 4' } :
      { profileId: id === 'pinned' ? 'Profile 4' : undefined }) }), ego: { async run(input) {
    state.browser.push(input.profileId);
    return { state: 'succeeded', result: { spaceId: 8 } };
  } } };
  async function invoke(entry, args, store) {
    if (args.includes('--help')) return 'help';
    if (args[0] === 'system' && args[1] === 'session') {
      return { defaultSessionId: other.sessionId, sessions: store ? (state.verified ? [{ ...actor, isDefault: true }] : []) : [other, actor] };
    }
    if (args[0] === 'system' && args[1] === 'login') {
      assert.match(store, /Profile%204$/);
      assert.equal(args[args.indexOf('--username') + 1], 'a@example.test');
      assert.equal(args.includes('fixture'), false);
      assert.equal((await loginEnv(entry, args)).BOUND_PWD, 'fixture');
      state.logins++;
      state.verified = true;
      return { ...actor, validated: true };
    }
    assert.equal(args[args.indexOf('--session-id') + 1], state.expectedSession || actor.sessionId);
    if (args[0] === 'whoami') {
      state.probes = (state.probes || 0) + 1;
      if (!state.verified) throw cliFailure(entry, args, { stderr: state.failure || 'HTTP 401' });
      return { userid: state.identity, tenantid: actor.tenantId };
    }
    assert.match(store, /Profile%204$/);
    state.calls.push(args);
    if (state.businessError) throw cliFailure(entry, args, { stderr: 'HTTP 401' });
    if (args[0] === 'formula' && state.onFormula) return state.onFormula(JSON.parse(args[3]));
    if (args[0] === 'workflow') return { errcode: 0, data: [{ name: 'review' }] };
    if (args[2] === 'get') return { app: { id: 'a', appCode: 'code', appDomain: 'domain' } };
    if (args[2] === 'set-prop') return { success: true, microserviceCode: 'm', billNo: 'b', tplId: 't', field: 'f',
      prop: 'required', dryRun: args.includes('--dry-run'), results: [{ groupId: 'g', designId: 'd', status: 'unchanged' }] };
    return { fields: [{ fieldName: 'f' }], apps: [], pages: [], bizobjs: [] };
  }
  const catalog = productCatalog(() => {}, service, 'execution');
  const bound = registerYonbuilder(catalog.add, service, invoke);
  const call = (action, operation, args, runId = 'pinned') => catalog.read({ action, operation, args, runId });
  const operations = new Map();
  registerFormula(operations, service, invoke);
  return { state, call, bound, formula: operations.get('flagship_formula_query') };
}

test('formula fields share one identity verification and keep lookup values out of expressions', async t => {
  const { state, formula } = await setup(t);
  state.verified = true;
  const args = { runId: 'pinned', uri: 'demo.Customer', fields: ['name', 'code', 'name'], key: 'id', value: "A'B" };
  const result = await formula.method(formula.schema.parse(args));
  assert.equal(state.probes, 1);
  assert.equal(state.calls.length, 2);
  assert.equal(result.reusedSession, false);
  assert.deepEqual(result.results.map(r => r.field), ['name', 'code']);
  assert.ok(result.timings.totalMs >= result.timings.sessionMs);
  const input = JSON.parse(state.calls[0][3]);
  assert.equal(input.formula, "getValue('demo.Customer','name','id',lookupValue)");
  assert.equal(input.params.lookupValue, args.value);
  // Dotted relation paths are accepted, and a second call in the same run reuses the verified session.
  assert.equal(formula.schema.safeParse({ ...args, fields: ['merchantDetails.stopstatus', 'merchantId.code'] }).success, true);
  assert.equal(formula.schema.safeParse({ ...args, fields: ["merchantDetails.stopstatus','bad"] }).success, false);
  assert.equal(formula.schema.safeParse({ ...args, key: "id','bad" }).success, false);
  const reused = await formula.method({ ...args, fields: ['merchantDetails.stopstatus'] });
  assert.equal(reused.reusedSession, true);
  assert.equal(reused.timings.sessionMs, 0);
  assert.equal(state.probes, 1);
  state.businessError = true;
  await assert.rejects(formula.method({ ...args, fields: ['a', 'b', 'c', 'd'] }), /401/);
  assert.equal(state.calls.length, 6);
  // Error evicts the cached session so the next call verifies identity again.
  state.businessError = false;
  const refreshed = await formula.method({ ...args, fields: ['code'] });
  assert.equal(refreshed.reusedSession, false);
  assert.equal(state.probes, 2);
});

test('formula refills a free slot without waiting for the slowest field and retains the routed identity', async t => {
  const { state, formula } = await setup(t);
  state.verified = true;
  const started = [];
  const releases = [];
  state.onFormula = input => new Promise(resolve => {
    started.push(input.formula);
    releases.push(resolve);
  });
  const pending = formula.method({ runId: 'routed', uri: 'demo.Customer', key: 'id', value: '7',
    fields: ['a', 'b', 'c', 'd', 'a'] });
  await new Promise(setImmediate);
  assert.equal(started.length, 3);
  releases[1](false);
  await new Promise(setImmediate);
  assert.equal(started.length, 4);
  releases[3](null);
  releases[2](0);
  releases[0]('first');
  const { results } = await pending;
  assert.deepEqual(results.map(r => r.field), ['a', 'b', 'c', 'd']);
  assert.deepEqual(results.map(r => r.result), ['first', false, 0, null]);
  assert.equal(state.probes, 1);
});

test('all catalog CLI paths inherit the run identity, even when the default belongs to someone else', async t => {
  const { call, state, bound } = await setup(t);
  const reads = await Promise.all([call('fields', 'yonbuilder_field_get', field),
    call('metadata', 'yonbuilder_app_list', {})]);
  assert.equal(reads[0].count, 1);
  assert.equal(state.logins, 1);
  const update = { ...field, group: 'g', property: 'required', value: 'false' };
  await call('fields', 'yonbuilder_field_preview', update);
  const probes = state.probes;
  assert.equal((await call('fields', 'yonbuilder_field_set', { ...update, targetTenantId: 't' })).verified, true);
  assert.equal(state.probes - probes, 2);
  await call('metadata', 'yonbuilder_app_get', { appCode: 'code' });
  await call('metadata', 'yonbuilder_bizobj_list', { appCode: 'code' });
  await call('metadata', 'yonbuilder_page_list', { appCode: 'code', bizobjCode: 'obj' });
  await call('workflow', 'workflow_bill_predict', { billType: 'b', billNo: 'n', businessObject: 'o',
    billId: 'i', initiatorUserId: 'u', startProcessOrg: 'g', category: 'c', source: 's' });
  await call('cli', 'yonbuilder_cli', { entry: 'bip-cli', argv: ['metadata', 'find'] });
  await call('page', 'yonbuilder_open', { kind: 'app', appCode: 'code' });
  await call('page', 'yonbuilder_current_page', { spaceId: 8 });
  assert.deepEqual(state.browser, ['Profile 4', 'Profile 4']);
  assert.equal((await bound({ runId: 'pinned', isolated: true })).sessionId, actor.sessionId);
  assert.equal(state.logins, 1);
  assert.deepEqual(state.calls.map(args => args.slice(0, 3).join(' ')).sort(), [
    'yonbuilder ui fields', 'yonbuilder app list', 'yonbuilder ui set-prop', 'yonbuilder ui set-prop',
    'yonbuilder ui set-prop', 'yonbuilder app get', 'yonbuilder app get', 'yonbuilder bizobj list',
    'yonbuilder page list', 'workflow bill submit-predict', 'metadata find --session-id', 'yonbuilder app get'
  ].sort());
});

test('no login on discovery, conflicting identities, non-auth failures or missing authorization', async t => {
  const { call, state } = await setup(t);
  const get = (extra, runId) => call('fields', 'yonbuilder_field_get', { ...field, ...extra }, runId);
  assert.equal(await call('cli', 'yonbuilder_cli', { entry: 'bip-cli', argv: ['whoami', '--help'] }), 'help');
  await assert.rejects(get({ profileId: 'Profile 2' }), { code: 'PROFILE_MISMATCH' });
  await assert.rejects(get({ sessionId: other.sessionId }), { code: 'SESSION_MISMATCH' });
  await assert.rejects(get({ baseUrl: 'https://elsewhere.test' }), { code: 'SESSION_MISMATCH' });
  await assert.rejects(get({}, 'unset'), { code: 'CLI_PROFILE_REQUIRED' });
  await assert.rejects(call('cli', 'yonbuilder_cli', { entry: 'bip-cli',
    argv: ['whoami', '--session-id=session-b'] }), { code: 'SESSION_MISMATCH' });
  for (const failure of ['ETIMEDOUT', '用户没有当前功能的权限', '验证码', 'unknown option']) {
    state.failure = failure;
    await assert.rejects(get({}), { code: 'YONBUILDER_CLI_FAILED' });
  }
  state.failure = 'HTTP 401';
  state.expectedSession = other.sessionId;
  await assert.rejects(get({ sessionId: other.sessionId }, 'unset'), { code: 'CLI_LOGIN_REQUIRED' });
  assert.equal(state.logins, 0);
  assert.equal(state.calls.length, 0);
  assert.equal(managed({ YONCLAW_REQ_PROXY_BASE_URL: 'host' }), true);
  assert.equal(managed({ YONCLAW_REQ_PROXY_BASE_URL: 'host', YONCODE_VER: 'local' }), false);
});

test('wrong post-login identity stops dispatch; business failures never trigger a write replay', async t => {
  const { call, state } = await setup(t);
  state.identity = 'b';
  await assert.rejects(call('fields', 'yonbuilder_field_get', field), { code: 'CLI_IDENTITY_MISMATCH' });
  assert.equal(state.calls.length, 0);
  state.identity = 'a';
  state.businessError = true;
  await assert.rejects(call('fields', 'yonbuilder_field_set', { ...field, group: 'g', property: 'required',
    value: 'true', targetTenantId: 't' }), { code: 'YONBUILDER_CLI_FAILED' });
  assert.equal(state.calls.length, 1);
  assert.equal(state.logins, 1);
});
