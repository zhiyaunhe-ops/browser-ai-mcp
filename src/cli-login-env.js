'use strict';

const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { parseArgs, parseEnv } = require('node:util');
const { DEFAULT_EDITION, productEdition, isAdvancedEdition } = require('./product-edition');
const { clientEnv } = require('./client-context');

function advancedBindingFile() {
  try { return JSON.parse(clientEnv().BROWSER_AI_CLI_LOGIN_BINDING || '{}').file; }
  catch { throw Object.assign(new Error('Cannot read the Advanced UAT binding.'), { code: 'BROWSER_BINDING_INVALID' }); }
}

// Give the password only to the exact CAS login subprocess, never to the MCP
// process environment or to browser/script subprocesses.
async function loginEnv(entry, argv, env = process.env) {
  if (!env.BROWSER_AI_CLI_LOGIN_BINDING || entry !== 'bip-cli' ||
      argv.slice(0, 3).join(' ') !== 'system login password') return;
  const binding = JSON.parse(env.BROWSER_AI_CLI_LOGIN_BINDING);
  const source = 'env:' + binding.variable;
  if (!argv.slice(3).some(arg => arg === source || arg === '--password-source=' + source)) return;
  const options = Object.fromEntries([
    'base-url', 'tenant-id', 'username', 'password-source', 'max-risk-retries', 'format'
  ].map(key => [key, { type: 'string' }]));
  const { values, tokens } = parseArgs({ args: argv.slice(3), options, tokens: true });
  if (new Set(tokens.map(t => t.name)).size !== tokens.length ||
      values['base-url'] !== binding.baseUrl || values['tenant-id'] !== binding.tenantId ||
      !values.username || values['password-source'] !== source) {
    throw new Error('CLI password binding requires username, the configured tenant and base URL exactly once.');
  }
  const file = await load(binding);
  if (!binding.userKeys.some(key => file[key] === values.username) || !file[binding.passwordKey]) {
    throw new Error('The CLI login account is not bound or its password is missing.');
  }
  return { ...env, [binding.variable]: file[binding.passwordKey] };
}

async function load(binding) {
  try {
    return parseEnv(await readFile(binding.file, 'utf8'));
  } catch {
    throw new Error('Cannot load the configured CLI login environment file.');
  }
}

// Only origins are shared. A client's account binding takes precedence and
// remains private to its launcher; site defaults never supply an identity.
async function boundRunTarget(binding, label = DEFAULT_EDITION, directory) {
  const edition = productEdition(label);
  if (!isAdvancedEdition(edition) && ![DEFAULT_EDITION, 'YonBuilder'].includes(edition)) {
    throw Object.assign(new Error('请为此产品提供目标 url。'), { code: 'INVALID_ARGUMENT' });
  }
  let url;
  if (isAdvancedEdition(edition)) {
    if (binding.file) url = (await load(binding)).ASP_BIP_UAT_URL;
  } else {
    url = binding.baseUrl;
  }
  if (!url) {
    try {
      const sites = JSON.parse(await readFile(join(directory, 'edition-sites.json'), 'utf8'));
      url = isAdvancedEdition(edition) ? sites.advanced : sites.flagship;
    } catch (error) {
      if (error.code !== 'ENOENT') throw Object.assign(new Error('无法读取站点配置 edition-sites.json。'),
        { code: 'BROWSER_BINDING_INVALID' });
    }
  }
  const site = URL.parse(url);
  if (!site || !['https:', 'http:'].includes(site.protocol) || site.username || site.password) {
    throw Object.assign(new Error('此版本未配置站点，请提供已确认的 url 或在 edition-sites.json 配置站点。'),
      { code: 'BROWSER_BINDING_INVALID' });
  }
  return { url: site.origin + '/', domain_tag: edition };
}

async function employeeRouteRole(binding) {
  if (!binding.file) return 'employee';
  const role = (await load(binding)).ASP_UAT_EMPLOYEE_ROLE ?? 'employee';
  if (role !== 'employee' && role !== 'yonyou') {
    throw Object.assign(new Error('ASP_UAT_EMPLOYEE_ROLE must be employee or yonyou.'), { code: 'UAT_ROLE_UNBOUND' });
  }
  return role;
}

async function passwordLoginArgs(binding, account) {
  const username = (await load(binding))[account.userKey];
  if (!username) throw Object.assign(new Error('Profile login has no bound username.'), { code: 'CLI_BINDING_INVALID' });
  return ['system', 'login', 'password', '--base-url', binding.baseUrl, '--tenant-id', binding.tenantId,
    '--username', username, '--password-source', 'env:' + binding.variable, '--max-risk-retries', '0', '--format', 'json'];
}

module.exports = { loginEnv, passwordLoginArgs, employeeRouteRole, boundRunTarget, advancedBindingFile };
