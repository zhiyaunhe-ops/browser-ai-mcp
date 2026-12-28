'use strict';

const { generateKeyPairSync, privateDecrypt, randomUUID } = require('node:crypto');
const { project } = require('./query-projection');

const origin = 'https://global.yonyoucloud.com';
const tokens = new Map();
const verified = new Map();
const { contract, buildRequest } = require('./flagship-contract');

function resolveGrant(catalog, { apiId, application }) {
  const item = catalog.items.find(row => row.apiId === apiId);
  if (!item) throw Error('API not in catalog');
  const grants = item.grants.filter(g => g.published && !g.discarded && (!application || application === g.application));
  if (grants.length !== 1) throw Error('Select one published application grant');
  return grants[0];
}

async function request(url, init) {
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30000) });
    const body = await response.text();
    if (!response.ok) {
      let detail;
      try { detail = JSON.parse(body); } catch { /* Never expose raw HTTP bodies. */ }
      return { code: String(response.status), detail };
    }
    const detail = JSON.parse(body, (_, value, context) =>
      Number.isInteger(value) && !Number.isSafeInteger(value) ? context.source : value);
    return { code: String(detail.code), data: detail.data, detail };
  } catch {
    throw Error('Gateway transport or JSON response failed');
  }
}

async function authenticate(proof, privateKey) {
  const signed = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, Buffer.from(proof, 'base64'));
  const params = new URLSearchParams(JSON.parse(signed.toString('utf8')));
  const { data, code } = await request(origin + '/iuap-api-auth/open-auth/selfAppAuth/base/v1/getAccessToken?' + params);
  if (!['00000', '200'].includes(code) || !data?.access_token) throw Error('Application authentication failed: ' + safeCode(code));
  const seconds = Math.min(Number(data.expire) || 600, 3600);
  return { token: data.access_token, until: Date.now() + Math.max(0, seconds - 60) * 1000 };
}

const safeCode = code => /^\d{3,12}$/.test(code) ? code : 'unexpected response';

function gatewayDiagnostic({ code, detail }) {
  const businessCode = String(detail?.code ?? code);
  const result = { code: /^[\w.-]{1,32}$/.test(businessCode) ? businessCode : safeCode(code) };
  if (detail?.code != null && businessCode !== code) result.httpStatus = safeCode(code);
  const message = detail?.message || detail?.msg || detail?.errorMessage;
  if (typeof message === 'string') {
    const line = message.split(/[\r\n]/, 1)[0];
    if (!/token|secret|password|passwd|authorization|bearer|cookie|signature|app[_-]?key|credential|密钥|密码|https?:|[{}<>@]/i.test(line))
      result.message = line.replace(/[\w.-]{32,}|\d{7,}/g, '[redacted]').slice(0, 240);
  }
  return result;
}

function checkNumbers(value) {
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))
    throw Error('Pass long IDs as strings');
  if (value && typeof value === 'object') Object.values(value).forEach(checkNumbers);
}

async function query(service, context, args, grant, send = request) {
  const { runId, binding, profileId, moduleUrl, revision } = context;
  const { apiId, data, requestId, resolutions } = args;
  const write = context.write === true;
  checkNumbers([data, args.queryParams]);
  if (write && (!requestId?.trim() || ![data, args.queryParams, args.pathParams, args.files].some(v => v && Object.keys(v).length)))
    throw Error('A write requires a unique requestId and nonempty input');
  const key = JSON.stringify([binding.tenantId, binding.userId, grant.application]);
  const target = JSON.stringify([key, revision, apiId, grant.path]);
  const round = (businessTool, input) => ({ runId, businessTool, profileId,
    requestId: randomUUID(), purpose: 'observe', timeoutMs: 60000, args: input });
  let session = tokens.get(key);
  const cached = session?.until > Date.now();
  if (write || !cached || !verified.has(target)) {
    // Only an ephemeral public key enters the workbench. A signed proof is single-use
    // here; the application secret stays in the authorized portal.
    const pair = cached ? null : generateKeyPairSync('rsa', { modulusLength: 2048 });
    const input = { binding, apiId, path: grant.path, application: grant.application,
      publicKey: pair?.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
    const check = await service.browserRun({ ...round('flagship_gateway_prepare', input),
      code: 'const api = await import(' + JSON.stringify(moduleUrl) + '); return api.prepare(page, input);'
    }, { waitMs: 120000 });
    if (check.state !== 'succeeded') throw Error(check.error?.message || 'Gateway preparation incomplete: ' + check.executionId);
    if (pair) {
      session = await authenticate(check.result.proof, pair.privateKey);
      tokens.set(key, session);
    }
    const def = contract(check.result.definition);
    if (def.path !== grant.path || !def.published) throw Error('Definition no longer matches grant');
    verified.set(target, def);
  }
  const def = verified.get(target);
  if (write !== (def.operation === 'flagship_api_execute')) throw Error('Use ' + def.operation + ' for this API');
  const { url, init } = buildRequest(def, args);
  const invoke = async () => {
    url.searchParams.set('access_token', session.token);
    const start = Date.now();
    const reply = await send(url, init);
    const responseMs = Date.now() - start;
    if (reply.code === '401' && tokens.get(key) === session) tokens.delete(key);
    if (reply.code !== '200') {
      const diagnostic = gatewayDiagnostic(reply);
      const error = Error('Gateway operation failed: ' + diagnostic.code);
      error.gateway = diagnostic;
      if (['401', '403'].includes(reply.code)) error.rejected = true;
      throw error;
    }
    if (write) return { apiId, transport: 'gateway', responseMs, code: reply.code, data: reply.data,
      next: 'Check item results and read the target independently. A gateway receipt is not business acceptance.' };
    if (reply.data === undefined) throw Error('Missing query response data');
    const emptyPage = reply.data?.recordCount === 0 && reply.data.recordList == null;
    const payload = emptyPage ? { ...reply.data, recordList: [] } : reply.data;
    const rowsAt = args.rowsAt ?? (Array.isArray(payload?.recordList) ? 'recordList' : undefined);
    const pagination = {};
    for (const field of ['pageIndex', 'pageSize', 'recordCount', 'pageCount']) {
      if (reply.data?.[field] != null) pagination[field] = reply.data[field];
    }
    return { apiId, transport: 'gateway', reusedToken: Boolean(cached), responseMs, pagination,
      ...project(payload, { ...args, rowsAt }) };
  };
  if (write) {
    const dispatch = round('flagship_api_execute', { apiId, application: grant.application, method: def.method, path: def.path });
    return service.browserRun({ ...dispatch, requestId, resolutions, purpose: 'execute' }, {
      body: { data, queryParams: args.queryParams, files: args.files, pathParams: args.pathParams },
      write: invoke, waitMs: 35000
    });
  }
  return service.browserRun(round('flagship_api_query', { ...args, application: grant.application }),
    { waitMs: 35000, read: invoke });
}

module.exports = { resolveGrant, query };
