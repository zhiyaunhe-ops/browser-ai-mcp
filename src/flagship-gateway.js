'use strict';

const { createHmac, generateKeyPairSync, privateDecrypt, randomUUID } = require('node:crypto');
const { project, recordsAt, at } = require('./query-projection');
const { readPage, planRead } = require('./flagship-plan');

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

function parsePayload(text) {
  return JSON.parse(text, (_, value, context) =>
    Number.isInteger(value) && !Number.isSafeInteger(value) ? context.source : value);
}

// Some gateways serialize an acknowledgement and a list as adjacent
// envelopes inside data. Frame on top-level boundaries, never on "}{" in
// a field. Every envelope must succeed and there must be exactly one list.
function objectFrames(text) {
  let start = 0, depth = 0, quoted = false;
  const frames = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') { i++; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === '{') depth++;
    if (c === '}' && --depth === 0) {
      frames.push(parsePayload(text.slice(start, i + 1)));
      start = i + 1;
    }
  }
  if (start !== text.length) throw Error('Incomplete frame');
  return frames;
}

function decodeRows(payload, structured) {
  if (typeof payload !== 'string') return { payload };
  const text = payload.trim();
  const framed = text.startsWith('{') && /}\s*{/.test(text);
  if (!framed && (!structured || !/^[\[{]/.test(text))) return { payload };
  const invalid = () => Object.assign(Error('网关记录格式不完整或返回了多组数据，不能当成空页或只取其中一组。'),
    { code: 'INVALID_QUERY_ROWS' });
  let frames;
  try {
    if (!framed) return { payload: parsePayload(text) };
    frames = objectFrames(text);
  } catch {
    // Never expose parser excerpts containing business values.
    throw invalid();
  }
  if (frames.length === 1) return { payload: structured ? frames[0] : payload };
  const lists = frames.filter(frame => Array.isArray(frame.data));
  if (frames.some(frame => String(frame.code) !== '200')) {
    throw Object.assign(Error('内层网关回执未全部成功。停止查询，不使用其他分段。'), { code: 'GATEWAY_FRAME_FAILED' });
  }
  if (lists.length !== 1 || frames.some(frame => !Array.isArray(frame.data) &&
      (typeof frame.data !== 'string' || /^[\[{]/.test(frame.data.trim())))) throw invalid();
  return { payload: lists[0].data, envelopeCount: frames.length };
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
    const detail = parsePayload(body);
    return { code: String(detail.code), data: detail.data, detail };
  } catch {
    throw Error('Gateway transport or JSON response failed');
  }
}

async function authenticate(proof, privateKey) {
  const signed = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, Buffer.from(proof, 'base64'));
  return exchange(JSON.parse(signed.toString('utf8')));
}

async function exchange(fields) {
  const params = new URLSearchParams(fields);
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

// The portal already verifies the selected path while preparing a gateway
// session. Reuse that very definition rather than opening the workbench a
// second time for select/where. Cache no business records or field values.
function gatewayContract(definition) {
  const def = contract(definition);
  if (def.operation === 'flagship_api_query' && Array.isArray(definition.request)) {
    def.request = definition.request;
    def.query = definition.query ?? [];
    def.paramsUntil = Date.now() + 5 * 60 * 1000;
  }
  return def;
}

function rememberDefinition({ binding, application, revision, apiId, path }, definition) {
  try {
    const def = gatewayContract(definition);
    if (!def.published || def.path !== path || def.operation !== 'flagship_api_query') return false;
    const key = JSON.stringify([binding.tenantId, binding.userId, application]);
    const target = JSON.stringify([key, revision, apiId, path]);
    verified.set(target, def);
    return true;
  } catch {
    return false;
  }
}

// Match the unpaged response, never infer a unique key from limit:1 or an input filter.
function projectRecord(payload, rowsAt, { select, formulaFallback: lookup }) {
  const records = recordsAt(payload, rowsAt);
  if (!records.length) return project(records, { select });
  const key = at(records[0], lookup.key);
  if (records.length !== 1 || !(typeof key === 'string' || Number.isSafeInteger(key)) || String(key) !== lookup.value) {
    throw Object.assign(Error('公式补查需要接口原始结果只有一条，且返回的唯一键与指定值一致。'), { code: 'FORMULA_RECORD_MISMATCH' });
  }
  const missing = [], present = [];
  for (const field of new Set(select)) {
    (at(records[0], field) === undefined ? missing : present).push(field);
  }
  const page = project(records, { select: present });
  if (missing.length) page.apiMissing = missing;
  return page;
}

async function query(service, context, args, grant, send = request) {
  const { runId, binding, profileId, moduleUrl, revision, indexedContract } = context;
  const { apiId, data, requestId, resolutions } = args;
  const write = context.write === true;
  const started = context.started ?? performance.now();
  const prepareStart = performance.now();
  let authMs = 0;
  checkNumbers([data, args.queryParams, args.requests, context.plan?.where]);
  if (write && (!requestId?.trim() || ![data, args.queryParams, args.pathParams, args.files].some(v => v && Object.keys(v).length)))
    throw Error('A write requires a unique requestId and nonempty input');
  const key = JSON.stringify([binding.tenantId, binding.userId, grant.application]);
  const target = JSON.stringify([key, revision, apiId, grant.path]);
  const round = (businessTool, input) => ({ runId, businessTool, profileId,
    requestId: randomUUID(), purpose: 'observe', timeoutMs: 60000, args: input });
  let session = tokens.get(key);
  const cached = session?.until > Date.now();
  if (!write && cached && !verified.has(target) && indexedContract) {
    rememberDefinition({ binding, application: grant.application, revision, apiId, path: grant.path }, indexedContract);
  }
  const withRequest = !!context.plan;
  if (write || !cached || !verified.has(target) || (withRequest && !(verified.get(target).paramsUntil > Date.now()))) {
    // Only an ephemeral public key enters the workbench. A signed proof is single-use
    // here; the application secret stays in the authorized portal.
    const pair = cached ? null : generateKeyPairSync('rsa', { modulusLength: 2048 });
    const input = { binding, apiId, path: grant.path, application: grant.application,
      ...(withRequest && { withRequest }),
      publicKey: pair?.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
    const check = await service.browserRun({ ...round('flagship_gateway_prepare', input),
      code: 'const api = await import(' + JSON.stringify(moduleUrl) + '); return api.prepare(page, input);'
    }, { waitMs: 120000 });
    if (check.state !== 'succeeded') throw Error(check.error?.message || 'Gateway preparation incomplete: ' + check.executionId);
    const preparedResult = check.result.truncated
      ? service.store.get('execution', check.executionId).result
      : check.result;
    const def = gatewayContract(preparedResult.definition);
    if (def.path !== grant.path || !def.published || (withRequest && preparedResult.definition.apiId !== apiId)) {
      throw Error('Definition no longer matches grant');
    }
    if (pair) {
      const authStart = performance.now();
      session = await authenticate(preparedResult.proof, pair.privateKey);
      authMs = performance.now() - authStart;
      tokens.set(key, session);
    }
    verified.set(target, def);
  }
  const def = verified.get(target);
  if (write !== (def.operation === 'flagship_api_execute')) throw Error('Use ' + def.operation + ' for this API');
  if (context.plan) {
    if (!def.request) throw Error('缺少请求定义，未发送业务查询。');
    args = { apiId, application: grant.application, ...planRead(def, context.plan) };
  }
  const prepared = performance.now();
  const timings = () => ({ catalogMs: Math.round(prepareStart - started),
    prepareMs: Math.round(prepared - prepareStart - authMs), authMs: Math.round(authMs),
    totalMs: Math.round(performance.now() - started) });
  const requests = (args.requests ?? [args]).map(input => buildRequest(def, input));
  const invoke = async ({ url, init }) => {
    url.searchParams.set('access_token', session.token);
    const start = performance.now();
    const reply = await send(url, init);
    const responseMs = Math.round(performance.now() - start);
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
    let { payload, envelopeCount } = decodeRows(reply.data, !!context.plan);
    if (payload?.recordCount === 0 && payload.recordList == null) payload = { ...payload, recordList: [] };
    const rowsAt = args.rowsAt ?? (Array.isArray(payload?.recordList) ? 'recordList' : undefined);
    const pagination = {};
    for (const field of ['pageIndex', 'pageSize', 'recordCount', 'pageCount']) {
      if (payload?.[field] != null) pagination[field] = payload[field];
    }
    const projectStart = performance.now();
    let formulaMs = 0;
    const supplement = async lookup => {
      const before = performance.now();
      try {
        return await context.readFormula({ runId, ...lookup });
      } catch (error) {
        return { error: { code: error.code || 'FORMULA_READ_FAILED', message: error.message } };
      } finally {
        formulaMs = performance.now() - before;
      }
    };
    const page = context.plan
      ? await readPage(payload === null ? null : recordsAt(payload, rowsAt), pagination, context.plan, supplement)
      : args.formulaFallback ? projectRecord(payload, rowsAt, args) : project(payload, { ...args, rowsAt });
    if (!context.plan && page.count === 0 && !page.bankInfo && !args.groupBy) {
      page.next = '本次筛选没有返回记录。按原请求和分页范围答复，不取消条件、换编码或另查样本作对照。';
    }
    if (args.formulaFallback && page.apiMissing) {
      // Keep the CLI evidence separate: its raw result is not an OpenAPI column.
      page.formula = await supplement({ ...args.formulaFallback, fields: page.apiMissing });
      if (page.formula.error) page.ok = false;
    }
    const projectMs = Math.round(performance.now() - projectStart - formulaMs);
    return { apiId, transport: 'gateway', reusedToken: Boolean(cached), responseMs, pagination,
      ...(envelopeCount && { envelopeCount }), ...page,
      timings: { ...timings(), responseMs, projectMs, ...(formulaMs && { formulaMs: Math.round(formulaMs) }) } };
  };
  if (write) {
    const dispatch = round('flagship_api_execute', { apiId, application: grant.application, method: def.method, path: def.path });
    return service.browserRun({ ...dispatch, requestId, resolutions, purpose: 'execute' }, {
      body: { data, queryParams: args.queryParams, files: args.files, pathParams: args.pathParams },
      write: () => invoke(requests[0]), waitMs: 35000
    });
  }
  const read = async () => {
    if (!args.requests) return invoke(requests[0]);
    const before = performance.now();
    const pages = await Promise.allSettled(requests.map(invoke));
    const failed = pages.find(page => page.status === 'rejected');
    if (failed) throw failed.reason;
    return { apiId, reusedToken: Boolean(cached), pages: pages.map(page => page.value),
      timings: { ...timings(), batchMs: Math.round(performance.now() - before) } };
  };
  const tool = context.plan ? 'flagship_api_read' : args.requests ? 'flagship_api_batch' : 'flagship_api_query';
  return service.browserRun(round(tool, { ...args, application: grant.application }), { waitMs: 35000, read });
}

// A provisioned application can read a pinned, published query without a portal session.
async function applicationReader(definition, appKey, appSecret) {
  const def = contract(definition);
  const billList = def.method === 'POST' && def.contentType === 'application/json' &&
    /^\/yonbip\/znbz\/rbsm\/api\/bill\/(expensebill|travelexpbill|loanbill|returnbill)\/list$/.test(def.path);
  if (def.operation !== 'flagship_api_query' || !(def.method === 'GET' || billList))
    throw Error('Expected published GET or bill list query');
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', appSecret).update('appKey' + appKey + 'timestamp' + timestamp).digest('base64');
  const session = await exchange({ appKey, timestamp, signature });
  return async data => {
    const { url, init } = buildRequest(def, { data });
    url.searchParams.set('access_token', session.token);
    const reply = await request(url, init);
    if (reply.code !== '200') throw Error('Gateway query failed: ' + safeCode(reply.code));
    return reply.data;
  };
}

module.exports = { resolveGrant, query, applicationReader, rememberDefinition };
