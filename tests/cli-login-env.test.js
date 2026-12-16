'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { loginEnv, employeeRouteRole } = require('../src/cli-login-env');

test('employee route reads the bound account preference without changing explicit account bindings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'employee-role-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, '.env');
  assert.equal(await employeeRouteRole({}), 'employee');
  await writeFile(file, 'OTHER=fixture\n');
  assert.equal(await employeeRouteRole({ file }), 'employee');
  await writeFile(file, 'ASP_UAT_EMPLOYEE_ROLE=yonyou\n');
  assert.equal(await employeeRouteRole({ file }), 'yonyou');
  await writeFile(file, 'ASP_UAT_EMPLOYEE_ROLE=configuration\n');
  await assert.rejects(employeeRouteRole({ file }), { code: 'UAT_ROLE_UNBOUND' });
});

test('a bound password reaches only the matching CLI login child', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cli-login-env-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, '.env');
  const users = ['test@example.com', 'second@example.com', 'third@example.com'];
  await writeFile(file, 'LOGIN_USER=test@example.com\nLOGIN_USER_2=second@example.com\nLOGIN_USER_3=third@example.com\nLOGIN_PASSWORD=fixture\nUNRELATED=ignore\n');
  const binding = {
    file, userKeys: ['LOGIN_USER', 'LOGIN_USER_2', 'LOGIN_USER_3'], passwordKey: 'LOGIN_PASSWORD',
    variable: 'BOUND_PWD', tenantId: 'test-tenant', baseUrl: 'https://example.com'
  };
  const env = { BROWSER_AI_CLI_LOGIN_BINDING: JSON.stringify(binding) };
  const args = ['system', 'login', 'password', '--username', users[0],
    '--base-url', binding.baseUrl, '--tenant-id', binding.tenantId, '--password-source', 'env:BOUND_PWD'];
  const child = await loginEnv('bip-cli', args, env);
  assert.equal(child.BOUND_PWD, 'fixture');
  assert.equal(child.UNRELATED, undefined);
  assert.equal(env.BOUND_PWD, undefined);
  assert.equal(await loginEnv('bip-cli', ['yonbuilder', 'ui', 'fields'], env), undefined);
  assert.equal(await loginEnv('bip-cli', args.slice(0, -2), env), undefined);
  for (const user of users.slice(1)) {
    assert.equal((await loginEnv('bip-cli', args.map(v => v === users[0] ? user : v), env)).BOUND_PWD, 'fixture');
  }
  await assert.rejects(loginEnv('bip-cli', args.map(v => v === users[0] ? 'other@example.com' : v), env), /not bound/);
  await assert.rejects(loginEnv('bip-cli', [...args, '--username', users[0]], env), /exactly once/);
  await assert.rejects(loginEnv('bip-cli', args.map(v => v === binding.tenantId ? 'other' : v), env), /configured/);
  await assert.rejects(loginEnv('bip-cli', [...args, '--input', '{}'], env), /Unknown option/);
});
