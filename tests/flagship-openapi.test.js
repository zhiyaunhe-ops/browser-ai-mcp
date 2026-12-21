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
