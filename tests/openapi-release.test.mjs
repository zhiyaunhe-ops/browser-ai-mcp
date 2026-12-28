import test from 'node:test';
import assert from 'node:assert/strict';
import { target, plan } from '../scripts/openapi-release.mjs';

const input = { origin: 'https://example.test', edition: 'advanced', apiId: 'one', application: 'app' };
const path = '/nccloud/api/object/read';

test('one registration only, preview by default and separate publication', () => {
  assert.equal(target(input).mode, 'plan');
  for (const apiId of [['one'], '*', 'one,two', '']) assert.throws(() => target({ ...input, apiId }));
  const preview = state => plan(target(input), { path, ...state }).action;
  assert.equal(preview({ published: false, granted: true }), 'publisher_required');
  assert.equal(preview({ published: true, granted: false }), 'grant');
  assert.equal(preview({ published: null, granted: true }), 'already_granted');
  assert.equal(preview({}), 'unknown');
});

test('confirmation cannot be reused across a different target or for publication', () => {
  const { confirm } = plan(target(input), { path, granted: false });
  const cmd = { ...input, mode: 'apply', expectedPath: path, confirm };
  assert.equal(target(cmd).mode, 'apply');
  for (const change of [{ apiId: 'two' }, { application: 'other' }, { expectedPath: '/other' },
    { origin: 'https://another.test' }, { mode: 'publish', publisherPath: '/console' }]) {
    assert.throws(() => target({ ...cmd, ...change }));
  }
  assert.throws(() => plan(target(cmd), { path: '/changed' }));
  assert.throws(() => target({ ...input, edition: 'flagship' }));
});
