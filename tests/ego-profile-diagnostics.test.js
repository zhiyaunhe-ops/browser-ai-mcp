'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { EgoAdapter } = require('../src/ego');

test('a real generated Ego round reports available profile IDs without replacing the original failure', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-profile-diagnostic-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const available of [true, false]) {
    const round = path.join(directory, available ? 'listed' : 'unavailable');
    const adapter = new EgoAdapter({ command: path.join(directory, 'missing-ego-browser') });
    await adapter.run({ runId: 'profile-check', executionId: 'profile-check-1',
      profileId: 'requested-id', directory: round, code: 'throw new Error("must not execute")' });
    const entry = `globalThis.taskSpace = async () => { throw Object.assign(new Error('Profile missing'), { code: 'EGO_PROFILE_NOT_FOUND' }); };
globalThis.profiles = async () => ${available ? '[{ id: "actual-id", name: "Display label" }]' : '{ throw new Error("list unavailable"); }'};
await import(${JSON.stringify(pathToFileURL(path.join(round, 'round.mjs')).href)});`;
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', entry], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(fs.readFileSync(path.join(round, 'result.json'), 'utf8'));
    assert.equal(result.state, 'failed');
    assert.equal(result.executionStopped, true);
    assert.equal(result.error.code, 'EGO_PROFILE_NOT_FOUND');
    assert.match(result.error.message, /requested-id/);
    assert.match(result.error.message, available ? /actual-id/ : /could not list/);
  }
});

test('an existing Ego space with a different profile is rejected before takeover', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-profile-mismatch-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const adapter = new EgoAdapter({ command: path.join(directory, 'missing-ego-browser') });
  await adapter.run({ runId: 'check', executionId: 'check-space', profileId: 'Profile 4',
    spaceId: 9, directory, code: 'throw new Error("must not execute")' });
  const entry = `globalThis.listTaskSpaces = async () => [{ id: 9, profileId: "Profile 2" }];
globalThis.taskSpace = async () => { throw new Error('must not open the space'); };
await import(${JSON.stringify(pathToFileURL(path.join(directory, 'round.mjs')).href)});`;
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', entry], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(fs.readFileSync(path.join(directory, 'result.json'), 'utf8'));
  assert.equal(result.error.code, 'PROFILE_MISMATCH');
  assert.equal(result.state, 'failed');
  assert.equal(result.executionStopped, true);
});
