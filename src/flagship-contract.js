'use strict';

// The portal's operation family can be missing, or contradict the translated
// title. Never infer a read from the HTTP verb or a fragment of the route.
function classify(def) {
  const title = (def.name || '').replaceAll('_', ' ');
  const read = /\b(query|inquiry|retrieve|lookup|search|obtain|details?|polling|pagination|fetch|get)\b|查询|获取|详情|列表查询|读取/i.test(title);
  const change = /\b(preserv\w*|sav\w*|delet\w*|creat\w*|updat\w*|add|insert|edit|chang\w*|submit\w*|submission|withdraw\w*|issue|accession|activat\w*|disable\w*|enable\w*|deactivat\w*|import|upload|send|push|sync\w*|review|approve|audit|cancel|modif\w*|reject\w*|return\w*|execute|set|remove|clear|generate|trigger|post)\b|新增|保存|修改|删除|更新|提交|审批|审核|退回|驳回|作废|写入|上传|下发|同步|生成|推送|启用|停用|设置/i.test(title);
  if ([4, 5, 6, 7].includes(def.apiType)) return 'write';
  if (/delet\w* (record|progress|result).*query|删除结果查询/i.test(title)) return 'query';
  if (change) return 'write';
  if (read || [1, 2, 3].includes(def.apiType)) return 'query';
  return 'unclassified';
}

function contract(def) {
  const { method, path, contentType, published, apiType, name } = def;
  if (path?.includes('//') || !['GET', 'POST'].includes(method) || !/^\/[\w.{}\/-]+$/.test(path) ||
      path.split('/').some(part => ['.', '..'].includes(part))) throw Error('Invalid gateway declaration');
  const kind = classify(def);
  return { method, path, contentType, published, apiType, name, kind,
    operation: !published ? null : kind === 'query' ? 'flagship_api_query' : 'flagship_api_execute' };
}

function parameters(values, target) {
  for (const [key, value] of Object.entries(values)) {
    if (/^access_token$/i.test(key)) throw Error('Authentication is managed by the gateway');
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== null && typeof item === 'object') throw Error('Expected scalar parameter: ' + key);
      target.append(key, String(item));
    }
  }
}

function buildRequest(def, { data, pathParams = {}, queryParams = {}, files = [] }) {
  const { method, path, contentType } = def;
  const used = new Set();
  const route = path.replace(/\{([\w.-]+)\}/g, (_, key) => {
    const value = pathParams[key];
    if (!Object.hasOwn(pathParams, key) || !value || /[\/\\%?#]/.test(value) || ['.', '..'].includes(value))
      throw Error('Missing or invalid path parameter: ' + key);
    used.add(key);
    return encodeURIComponent(value);
  });
  if (/[{}]/.test(route) || Object.keys(pathParams).some(k => !used.has(k))) throw Error('Path parameter mismatch');
  const url = new URL('/iuap-api-gateway' + route, 'https://global.yonyoucloud.com');
  const init = { method };
  parameters(queryParams, url.searchParams);
  if (files.length && contentType !== 'multipart/form-data') throw Error('Files require a multipart operation');
  if (method === 'GET') {
    if (Array.isArray(data)) throw Error('GET expects named parameters');
    parameters(data, url.searchParams);
  } else if (contentType === 'multipart/form-data') {
    init.body = new FormData();
    parameters(data, init.body);
    for (const file of files) {
      const bytes = Buffer.from(file.base64, 'base64');
      if (bytes.toString('base64') !== file.base64) throw Error('Invalid base64 file');
      init.body.append(file.field, new Blob([bytes], { type: file.type }), file.name);
    }
  } else if (contentType === 'application/x-www-form-urlencoded') {
    init.body = new URLSearchParams();
    parameters(data, init.body);
  } else {
    if (contentType && !['application/json', '0'].includes(contentType)) throw Error('Unsupported body type');
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(data);
  }
  return { url, init };
}

module.exports = { classify, contract, buildRequest };
