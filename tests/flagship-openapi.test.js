'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeCatalog, find } = require('../src/flagship-openapi');
const { project } = require('../src/query-projection');

test('join grants by stable ID, retaining alternate groups and grant-only entries', () => {
  const docs = [{ apiId: 'a', name: 'List', group: 'Sales' }, { apiId: 'a', name: 'List', group: 'Other' },
    { apiId: 'b', name: 'List', group: 'Public' }];
  const items = mergeCatalog(docs, [{ application: 'One', rows: [
    { apiId: 'a', name: 'List', path: '/orders/list', published: true },
    { apiId: 'c', name: 'Private', path: '/hidden/list', published: false }
  ] }]);
  assert.equal(items.length, 3);
  assert.equal(items[0].groups.length, 2);
  assert.equal(find({ items }, { application: 'One', keyword: 'orders' }).matched, 1);
  assert.equal(find({ items }, { granted: false }).items[0].apiId, 'b');
  assert.equal(find({ items }, { granted: true, offset: 1 }).items[0].apiId, 'c');
});

test('keep sparse rows across the flagship recordList envelope', () => {
  const data = { recordList: [{ id: 1 }, { id: 2, contact: { value: 'x' } }] };
  const page = project(data, { rowsAt: 'recordList', select: ['id', 'contact.value'] });
  assert.deepEqual(page.missingCounts, { 'contact.value': 1 });
  assert.equal(page.rows[0]['contact.value'], null);
});

const { resolveGrant, query } = require('../src/flagship-gateway');

test('gateway requires a single published read route from the selected application', () => {
  const item = { apiId: 'a', grants: ['one', 'two'].map(application =>
    ({ application, path: '/yonbip/order/list', published: true })) };
  const resolve = application => resolveGrant({ items: [item] }, { apiId: 'a', application });
  assert.throws(() => resolve(), /one published/);
  assert.equal(resolve('two').application, 'two');
  item.grants[0].published = false;
  assert.equal(resolve().application, 'two');
  for (const path of ['/yonbip/order/save', '/yonbip/../list', 'https://example.com/list']) {
    item.grants[1].path = path;
    assert.throws(() => resolve(), /read operations/);
  }
});

test('gateway signs once per application, sends native POST reads and drops rejected sessions', async t => {
  const { publicEncrypt } = require('node:crypto');
  let signed = 0, requests = 0;
  t.mock.method(global, 'fetch', async url => {
    assert.equal(new URL(url).pathname, '/iuap-api-auth/open-auth/selfAppAuth/base/v1/getAccessToken');
    return { ok: true, json: async () => ({ code: '00000', data: { access_token: 'fixture' } }) };
  });
  const service = { async browserRun(round, { read }) {
    if (read) {
      assert.equal(round.code, undefined);
      return read();
    }
    signed++;
    const key = Buffer.from(round.args.publicKey, 'base64');
    const proof = publicEncrypt({ key, format: 'der', type: 'spki', oaepHash: 'sha256' }, Buffer.from('{}'));
    return { state: 'succeeded', result: { proof: proof.toString('base64') } };
  } };
  const context = { binding: { tenantId: 'test', userId: 'one' }, revision: '1' };
  const args = { apiId: 'orders', data: { pageIndex: 2 }, select: ['id'] };
  const grant = { application: 'sales', path: '/yonbip/orders/list' };
  const run = () => query(service, context, args, grant, async (url, options) => {
    assert.equal(url.pathname, '/iuap-api-gateway/yonbip/orders/list');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), args.data);
    if (++requests === 3) return { code: '401' };
    return { code: '200', data: { recordList: [{ id: 4, extra: 3 }], pageIndex: 2 } };
  });
  assert.deepEqual((await run()).rows, [{ id: 4 }]);
  assert.equal((await run()).reusedToken, true);
  await assert.rejects(run(), /401/);
  assert.equal(requests, 3);
  assert.equal((await run()).reusedToken, false);
  assert.equal(signed, 2);
  grant.application = 'other';
  assert.equal((await run()).reusedToken, false);
});
