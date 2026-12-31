'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { registerYonbuilder } = require('../src/yonbuilder');
const { withClient } = require('../src/client-context');
const { productCatalog } = require('../src/product-catalog');

const change = { kind: 'script_binding', profileId: 'designer', origin: 'https://example.test',
  appcode: 'demo', billno: 'card', domain: 'demoDomain', source: 'const label = "演示";\n',
  before: null, saveAndEnable: true };
function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'binding-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const run = { profileId: change.profileId, url: change.origin + '/home', browserRole: 'configuration',
    domain_tag: '超级版和旗舰版', criteria: [] };
  const service = { run: () => run, store: { directory } };
  let productTools;
  const catalog = productCatalog((name, description, schema, method) => {
    if (name === 'product_tools') productTools = args => method(schema.parse(args));
  }, service, 'execution');
  const state = { run, directory, writes: [], tenant: 'tenant', rows: [], content: '', version: 0 };
  const row = { id: '42', fkAppCode: 'demo', billno: 'card', type: 'billFront', ownDomain: 'demoDomain', dr: 0 };
  state.bind = () => state.rows.push({ ...row });
  const env = { BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify({ baseUrl: change.origin, tenantId: 'tenant',
    profiles: { designer: { userId: 'user', userKey: 'demo' } }, userKeys: ['demo'] }) };
  withClient({ env }, () => registerYonbuilder(catalog.add, service, async (entry, argv) => {
    assert.equal(entry, 'bip-cli');
    if (argv[0] === 'system') return { sessions: [{ baseUrl: change.origin, userId: 'user',
      tenantId: 'tenant', sessionId: 'demo' }] };
    assert.deepEqual(argv.slice(-4), ['--format', 'json', '--session-id', 'demo']);
    if (argv[0] === 'whoami') return { tenantid: state.tenant, userid: 'user' };
    assert.deepEqual(argv.slice(0, 2), ['yonbuilder', 'script']);
    const args = argv.slice(3, -4);
    switch (argv[2]) {
      case 'script-list':
        assert.deepEqual(args, ['--appcode', 'demo', '--type', 'billFront', '--full']);
        if (state.denied) throw new Error('denied');
        return state.rows;
      case 'script-get':
        assert.deepEqual(args, ['--id', '42']);
        return { data: { id: '42', type: 'billFront', runType: 'front', uneditable: false,
          fileContent: state.content, scriptVersion: state.version } };
      case 'mdf-bind':
        assert.deepEqual(args, ['--appcode', 'demo', '--billno', 'card', '--domain', 'demoDomain']);
        state.writes.push('bind');
        if (state.timeout) throw new Error('timeout');
        state.bind();
        if (state.wrong) state.rows[0].ownDomain = 'other';
        return { data: { ...row, scriptVersion: 0 } };
      case 'script-save':
        assert.deepEqual(args.slice(0, 5), ['--id', '42', '--appcode', 'demo', '--file']);
        state.writes.push('save');
        state.file = args[5];
        if (state.fail) throw new Error('save failed');
        if (state.falseReceipt) return { success: true };
        if (!state.stale) state.version++;
        if (!state.lost) state.content = fs.readFileSync(state.file, 'utf8');
        if (state.moved) state.rows = [];
        return { data: { id: '42', type: 'billFront', recordId: '7' } };
      default: assert.fail(argv[2]);
    }
  }));
  state.call = (operation = 'apply', patch = {}, requestId = 'first') =>
    productTools({ runId: 'r', action: 'config_sync', operation,
      args: { targetTenantId: 'tenant', requestId, changes: [{ ...change, ...patch }] } });
  return state;
}

test('product_tools config_sync previews, binds, saves, reads back and reuses', async t => {
  const s = setup(t);
  const [plan] = await s.call('preview');
  assert.equal(plan.action, 'bind_and_save');
  assert.deepEqual(s.writes, []);
  const result = await s.call();
  assert.equal(result.complete, true);
  const saved = result.results[0].result;
  assert.equal(saved.pageLoad, 'unverified');
  assert.equal(saved.version, 1);
  assert.equal(saved.before.version, 0);
  assert.equal(saved.sha256, plan.sha256);
  assert.equal(fs.existsSync(s.file), false);
  const log = fs.readFileSync(path.join(s.directory, 'config-sync', 'first.jsonl'), 'utf8');
  assert.ok(log.includes(plan.sha256) && !log.includes('const label'));
  const [{ before }] = await s.call('preview');
  await assert.rejects(s.call('apply', { before }), { code: 'EEXIST' });
  assert.equal((await s.call('apply', { before }, 'second')).results[0].state, 'unchanged');
  assert.deepEqual(s.writes, ['bind', 'save']);
});

test('existing empty binding requires exact preview and skips registration', async t => {
  const s = setup(t);
  s.bind();
  await assert.rejects(s.call());
  const [{ before }] = await s.call('preview');
  assert.equal((await s.call('apply', { before })).complete, true);
  assert.deepEqual(s.writes, ['save']);
  await assert.rejects(s.call('apply', { before }, 'stale'));
  const [{ before: now }] = await s.call('preview');
  await assert.rejects(s.call('apply', { before: now, source: 'other()' }, 'replace'));
});

test('rejects invalid source, identity, ambiguous inventory and missing permissions before writes', async t => {
  const s = setup(t);
  for (const patch of [{ source: 'function (' }, { source: ' ' }, { origin: 'https://other.test' },
    { profileId: 'other' }, { domain: '' }, { before: undefined }]) await assert.rejects(s.call('apply', patch));
  s.run.browserRole = 'employee';
  await assert.rejects(s.call());
  s.run.browserRole = 'configuration';
  s.tenant = 'other';
  await assert.rejects(s.call());
  s.tenant = 'tenant';
  s.denied = true;
  await assert.rejects(s.call());
  s.denied = false;
  s.bind();
  await assert.rejects(s.call('preview', { domain: 'wrong' }));
  s.bind();
  await assert.rejects(s.call('preview'));
  assert.deepEqual(s.writes, []);
});

for (const fault of ['timeout', 'wrong', 'fail', 'falseReceipt', 'stale', 'lost', 'moved']) {
  test('uncertain ' + fault + ' stops and prevents blind registration retry', async t => {
    const s = setup(t);
    s[fault] = true;
    const result = await s.call();
    assert.equal(result.complete, false);
    assert.equal(result.results[0].state, 'needs_verification');
    s.rows = [];
    assert.equal((await s.call('apply', {}, 'retry')).complete, false);
    assert.deepEqual(s.writes, ['timeout', 'wrong'].includes(fault) ? ['bind'] : ['bind', 'save']);
  });
}

test('concurrent request IDs cannot register twice', async t => {
  const s = setup(t);
  const results = await Promise.allSettled(['a', 'b', 'a'].map(id => s.call('apply', {}, id)));
  assert.equal(results.filter(r => r.value?.complete).length, 1);
  assert.deepEqual(s.writes, ['bind', 'save']);
});

test('read-only reconciliation after a lost response never replays a mutation', async t => {
  const s = setup(t);
  s.fail = true;
  assert.equal((await s.call()).complete, false);
  const dir = path.join(s.directory, 'config-sync');
  const files = fs.readdirSync(dir);
  const lock = files.find(name => name.endsWith('.lock'));
  const journal = fs.readFileSync(path.join(dir, 'first.jsonl'), 'utf8');
  assert.equal(fs.readFileSync(path.join(dir, lock), 'utf8'), 'first');
  const [empty] = await s.call('preview');
  assert.equal(empty.action, 'save');
  assert.equal(empty.before.id, '42');
  assert.equal((await s.call('apply', { before: empty.before }, 'another')).complete, false);
  s.rows = [];
  assert.equal((await s.call('preview'))[0].action, 'bind_and_save');
  s.bind();
  s.version = 1;
  s.content = 'different()';
  assert.equal((await s.call('preview'))[0].action, 'conflict');
  s.content = change.source;
  const [late] = await s.call('preview');
  assert.equal(late.action, 'unchanged');
  assert.equal(late.before.sha256, empty.sha256);
  assert.equal(late.pageLoad, 'unverified');
  assert.equal(fs.readFileSync(path.join(dir, lock), 'utf8'), 'first');
  assert.equal(fs.readFileSync(path.join(dir, 'first.jsonl'), 'utf8'), journal);
  assert.deepEqual(s.writes, ['bind', 'save']);
});
