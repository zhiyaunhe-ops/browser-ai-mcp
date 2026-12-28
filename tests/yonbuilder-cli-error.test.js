'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cliFailure } = require('../src/cli-error');
for (const [path, stderr, summary] of [
  ['yonbuilder page list', 'unrecognized server response', '原因未确认'],
  ['whoami', 'YonClaw Python 代理缺少 yonbip-skill-utils，请确认依赖', '托管 Python 无法导入 yonbip-skill-utils'],
  ['template importtpl list', '用户没有当前功能（secret）的权限，请确认是否授权。 (code=409)', '当前业务身份缺少功能权限'],
  ['workbench service list', 'unknown option --private', 'CLI 报告参数错误'],
  ['yonbuilder ui fields', '[S5999] 登录凭证已失效或已过期，请运行 <cli> system login browser', 'CLI 会话登录凭证已失效或已过期（401/S5999）'],
  ['whoami', 'Request failed with status code 401', 'CLI 会话登录凭证已失效或已过期（401/S5999）'],
]) {
  test(path + ' failure preserves scope and excludes sensitive output', () => {
    const err = cliFailure('bip-cli', [...path.split(' '), '--token', 'secret'], {
      code: 1, stderr: stderr + '\nCookie: secret', stdout: '{"message":"secret"}',
    });
    assert.equal(err.code, 'YONBUILDER_CLI_FAILED');
    assert.deepEqual(err.cli, { command: 'bip-cli ' + path, exitCode: 1, summary });
    assert.doesNotMatch(err.message + JSON.stringify(err), /secret|private/);
  });
}
test('configuration failure keeps field diagnostics without raw arguments or credentials', () => {
  const err = cliFailure('bip-cli', ['metadata', 'character', 'add', '--name', 'private'], {
    code: 1, stderr: '[B4077] 新增特征失败：参照不能为空 token=private\nCookie: private'
  });
  assert.equal(err.cli.command, 'bip-cli metadata character add');
  assert.equal(err.cli.summary, 'B4077 新增特征失败：参照不能为空');
  assert.doesNotMatch(JSON.stringify(err), /private/);
});
test('archive reference format includes the required separator but not the server example', () => {
  const err = cliFailure('bip-cli', ['metadata', 'character', 'add'], {
    stderr: '新增特征失败：参照编码格式不正确，请按 领域编码.档案编码 格式填写，例如：private'
  });
  assert.equal(err.cli.summary, '参照编码格式不正确，请使用「领域编码.档案编码」');
});
test('template errors do not echo request bodies or session identifiers', () => {
  const err = cliFailure('bip-cli', ['yonbuilder', 'ui', 'set-prop'], {
    stderr: '[P3001] 保存失败: 字段不存在 {"cookie":"private"}\nAuthorization: Bearer abc'
  });
  assert.equal(err.cli.summary, 'P3001 保存失败 字段不存在');
});
