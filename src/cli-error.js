'use strict';

// Only expose known command paths and normalized diagnostics. CLI output can contain credentials.
const loginReasons = {
  INVALID_CREDENTIALS: '账号或密码不匹配', ACCOUNT_LOCKED: '账号异常或锁定',
  TFA_REQUIRED: '需要二次验证', CAPTCHA_REQUIRED: '需要验证码', RISK_GATE: '需要登录安全验证',
  TENANT_ERROR: '无法确认目标租户', PROTOCOL_CHANGED: 'CAS 登录响应不符合预期',
  SESSION_INVALID: '新会话校验失败', LOGIN_TIMEOUT: '登录等待超时', TRANSPORT_ERROR: '登录请求处理失败',
  INVALID_INPUT: '登录参数错误', LOGIN_CONFIG_ERROR: '登录配置错误', LOGIN_CANCELLED: '登录取消'
};
const paths = [
  'system login password', 'whoami', 'system yonbip env', 'template importtpl list', 'workbench service list', 'system session list', 'yonbuilder app list', 'yonbuilder app get',
  'yonbuilder bizobj list', 'yonbuilder page list', 'yonbuilder ui fields', 'yonbuilder ui templates',
  'metadata character add', 'metadata character assign', 'metadata character unstop',
  'yonbuilder ui reorder-fields', 'yonbuilder script script-save', 'yonbuilder ui set-prop', 'yonbuilder page-designer info', 'metadata find', 'erm find', 'find',
];
// Only field diagnostics and platform codes may cross the MCP boundary.
function configurationFailure(path, output) {
  if (!path?.startsWith('metadata character ') && !['yonbuilder script script-save', 'yonbuilder ui set-prop', 'yonbuilder ui reorder-fields'].includes(path)) return;
  const diagnostic = output.split(/\r?\n/).find(line =>
    /新增特征失败|特征分配失败|特征启用失败|保存失败|参照类型特征必须传入参照参数|Characteristic assignment failed/i.test(line));
  if (!diagnostic) return;
  const code = diagnostic.match(/\b[A-Z]\d{4}\b|\b\d{3}-\d{3}-\d{6}\b|\bcode[=: ]+\d{3}\b/i)?.[0];
  const line = diagnostic.match(/(?:新增特征失败|特征分配失败|特征启用失败|(?:脚本)?保存失败|参照类型特征必须传入参照参数|Characteristic assignment failed)[^\r\n]{0,300}/i)?.[0];
  if (line?.includes('参照编码格式不正确')) return '参照编码格式不正确，请使用「领域编码.档案编码」';
  const detail = line?.split(/(?:cookie|token|password|secret|authorization|密码|令牌|凭证|密钥|账号|https?:|["{}])/i)[0]
    .replace(/[^\p{Script=Han}，。：、；（）！？]+/gu, ' ').trim().slice(0, 120);
  return [code, detail].filter(Boolean).join(' ');
}

function cliFailure(entry, argv, error) {
  const path = paths.find(candidate => candidate.split(' ').every((word, index) => argv[index] === word));
  const command = path ? entry + ' ' + path : entry;
  const output = [error.stderr, error.stdout].map(value => String(value || '')).join('\n');
  let summary = '原因未确认', sessionExpired = false;
  const expired = /session expired|会话已过期|S5999|登录凭证已失效|登录凭证.{0,8}过期|status code 401|HTTP 401/i.test(output);
  if (/YonClaw Python (?:proxy requires|代理缺少)\s*yonbip-skill-utils/i.test(output)) summary = '托管 Python 无法导入 yonbip-skill-utils';
  else if (/用户没有当前功能[^\n]*的权限/.test(output)) summary = '当前业务身份缺少功能权限';
  else if (/unknown option|missing required argument|缺少必填参数/i.test(output)) summary = 'CLI 报告参数错误';
  else if (/验证码|短信验证|二次验证|captcha|\bMFA\b/i.test(output)) summary = 'CLI 登录需要人工验证，已停止';
  else if (/密码错误|密码不正确|用户名或密码|invalid credentials/i.test(output)) summary = 'CLI 登录凭据未通过，已停止';
  else if (expired) {
    summary = 'CLI 会话登录凭证已失效或已过期（401/S5999）';
    sessionExpired = true;
  } else if (/YonCode 环境下不可用/i.test(output)) summary = 'CLI 报告此命令在 YonCode 环境下不可用';
  else if (error.killed || error.code === 'ETIMEDOUT') summary = 'CLI 进程等待超时，执行结果未确认';
  else if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network error/i.test(output)) summary = 'CLI 网络连接失败';
  else if (error.code === 'ENOENT' || error.code === -1073741502 || error.code === 3221225794 || /0xC0000142|ENOENT/i.test(output)) summary = '托管 Node/CLI 启动失败';
  if (summary === '原因未确认') summary = configurationFailure(path, output) || summary;
  const reason = path === 'system login password' && Object.keys(loginReasons).find(key => output.includes(key));
  if (reason) {
    summary = 'CLI 登录失败：' + loginReasons[reason];
    if (reason === 'TRANSPORT_ERROR') {
      const cause = output.match(/HTTP [45]\d\d|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|Invalid URL|redirect|Unexpected token|invalid json|timeout/i);
      if (cause) summary += ' (' + cause[0] + ')';
    }
    sessionExpired = false;
  }
  const exitCode = Number.isInteger(error.code) ? error.code : null;
  const failure = new Error(command + ' 执行失败。' + summary);
  failure.code = 'YONBUILDER_CLI_FAILED';
  failure.sessionExpired = sessionExpired;
  failure.cli = { command, exitCode, summary, ...(reason ? { reason } : {}) };
  return failure;
}
module.exports = { cliFailure };
