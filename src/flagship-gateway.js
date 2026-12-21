'use strict';

const { generateKeyPairSync, privateDecrypt, randomUUID } = require('node:crypto');
const { project } = require('./query-projection');

const origin = 'https://global.yonyoucloud.com';
const tokens = new Map();
const verified = new Set();

function resolveGrant(catalog, { apiId, application }) {
  const item = catalog.items.find(row => row.apiId === apiId);
  if (!item) throw Error('API not in catalog');
  const grants = item.grants.filter(g => g.published && !g.discarded && (!application || application === g.application));
  if (grants.length !== 1) throw Error('Select one published application grant');
  const grant = grants[0];
  if (!/^\/yonbip\/(?:[\w.-]+\/)+(list|page_list|query|pageQuery|batchQueryDetail|queryList|batchQuery|detail|page|listPage)$/i.test(grant.path) ||
      grant.path.split('/').some(s => s === '.' || s === '..')) throw Error('Only known read operations can run');
  return grant;
}

async function request(url, init) {
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok) return { code: String(response.status) };
    const { code, data } = await response.json();
    return { code: String(code), data };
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

async function query(service, context, args, grant, send = request) {
  const { runId, binding, profileId, moduleUrl, revision } = context;
  const { apiId, data } = args;
  const key = JSON.stringify([binding.tenantId, binding.userId, grant.application]);
  const target = JSON.stringify([key, revision, apiId, grant.path]);
  const round = (businessTool, input) => ({ runId, businessTool, profileId,
    requestId: randomUUID(), purpose: 'observe', timeoutMs: 60000, args: input });
  let session = tokens.get(key);
  const cached = session?.until > Date.now();
  if (!cached || !verified.has(target)) {
    // Only an ephemeral public key enters the workbench. A signed proof is single-use
    // here; the application secret stays in the authorized portal.
    const pair = cached ? null : generateKeyPairSync('rsa', { modulusLength: 2048 });
    const input = { binding, apiId, path: grant.path, application: grant.application,
      publicKey: pair?.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
    const check = await service.browserRun({ ...round('flagship_gateway_prepare', input),
      code: 'const api = await import(' + JSON.stringify(moduleUrl) + '); return api.prepare(page, input);'
    }, { waitMs: 60000 });
    if (check.state !== 'succeeded') throw Error(check.error?.message || 'Gateway preparation incomplete');
    if (pair) {
      session = await authenticate(check.result.proof, pair.privateKey);
      tokens.set(key, session);
    }
    verified.add(target);
  }
  return service.browserRun(round('flagship_api_query', { ...args, application: grant.application }), {
    waitMs: 35000,
    read: async () => {
      const url = new URL('/iuap-api-gateway' + grant.path, origin);
      url.searchParams.set('access_token', session.token);
      const start = Date.now();
      const reply = await send(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data) });
      const responseMs = Date.now() - start;
      if (reply.code === '401' && tokens.get(key) === session) tokens.delete(key);
      if (reply.code !== '200' || reply.data === undefined) throw Error('Gateway query failed: ' + safeCode(reply.code));
      const rowsAt = args.rowsAt ?? (Array.isArray(reply.data?.recordList) ? 'recordList' : undefined);
      const pagination = {};
      for (const field of ['pageIndex', 'pageSize', 'recordCount', 'pageCount']) {
        if (reply.data?.[field] != null) pagination[field] = reply.data[field];
      }
      return { apiId, transport: 'gateway', reusedToken: Boolean(cached), responseMs, pagination,
        ...project(reply.data, { ...args, rowsAt }) };
    }
  });
}

module.exports = { resolveGrant, query };
