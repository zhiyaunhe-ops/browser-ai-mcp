import test from 'node:test';
import assert from 'node:assert/strict';
import catalog from '../src/product-catalog.js';
import release from '../src/openapi-release.js';
import client from '../src/client-context.js';

test('release intent selects the same group in both editions except native-only runs', () => {
  for (const domain_tag of ['高级版', '超级版和旗舰版']) {
    const route = catalog.editionRoute({ domain_tag, goal: '开放员工接口' });
    assert.equal(route.action, 'api_release');
    assert.match(route.next, /openapi_release/);
  }
  assert.deepEqual(catalog.editionRoute({ domain_tag: '高级版', goal: '查询接口', apiOnly: true })
    .productToolActions, ['ncc_openapi']);
});

test('host binds the original target and separates grant, publish and observation', async () => {
  const operations = new Map();
  const rounds = [];
  release.register(operations, {
    run: () => ({ url: 'https://example.test/' }),
    executions: id => rounds.filter(e => e.runId === id),
    browserRun: request => {
      rounds.push(request);
      return request;
    }
  }, 'advanced');
  const { schema, method } = operations.get('openapi_release');
  const target = { runId: 'run', application: 'app', apiId: 'one' };
  const call = args => method(schema.parse({ ...target, ...args }));
  assert.throws(() => call({ origin: 'https://other.example' }));
  assert.throws(() => call({ apiId: ['one'] }));
  await client.withClient({ env: { BROWSER_AI_CLI_LOGIN_BINDING: '{"file":"uat.env"}' } }, async () => {
    const p = await call({});
    assert.equal(p.purpose, 'observe');
    Object.assign(p, { executionId: 'p', state: 'succeeded', result: { action: 'grant', path: '/api', confirm: 'scope' } });
    const write = { mode: 'apply', requestId: 'k', planExecutionId: 'p' };
    for (const change of [{ apiId: 'other' }, { application: 'other' }, { runId: 'other' },
      { expectedPath: '/other' }, { mode: 'publish' }, { requestId: undefined }]) {
      await assert.rejects(call({ ...write, ...change }), { code: 'INVALID_ARGUMENT' });
    }
    const sent = await call(write);
    assert.equal(sent.purpose, 'execute');
    assert.equal(sent.args.confirm, 'scope');
    assert.equal(sent.args.expectedPath, '/api');
    await assert.rejects(call({ ...write, requestId: 'retry' }), /already|used/);
    assert.equal((await call({ mode: 'verify' })).purpose, 'observe');
    const pub = await call({ mode: 'plan-publish', expectedPath: '/api', publisherPath: '/portal' });
    Object.assign(pub, { executionId: 'pub', state: 'succeeded', result: { action: 'publish', confirm: 'pubscope' } });
    const result = await call({ mode: 'publish', requestId: 'pubkey', planExecutionId: 'pub' });
    assert.equal(result.args.publisherPath, '/portal');
    assert.equal(result.args.confirm, 'pubscope');
  });
});
