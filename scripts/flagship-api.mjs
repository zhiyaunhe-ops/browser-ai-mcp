import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { contract } from '../src/flagship-contract.js';
import { mergeCatalog } from '../src/flagship-openapi.js';

async function until(page, probe, label, arg, timeout = 16000, onStall) {
  const end = Date.now() + timeout;
  do {
    const result = await page.evaluate(probe, arg ?? null);
    if (result) return result;
    if (onStall && Date.now() >= end - timeout / 2 && Date.now() < end) {
      await onStall();
      onStall = undefined;
    }
    await new Promise(resolve => setTimeout(resolve, 160));
  } while (Date.now() < end);
  throw Error('Not confirmed: ' + label);
}

async function workbench(page, binding, service) {
  const origin = (binding.origin || 'https://global.yonyoucloud.com').replace(/\/+$/, '');
  const fast = await page.evaluate(async ({ origin, tenantId, userId, service }) => {
    if (location.origin !== origin || !window.diworkContext) return false;
    if (service && (!window.handlers?.openService || !document.querySelector('button'))) return false;
    const ctx = await window.diworkContext();
    if (!ctx?.userid) return false;
    if (ctx.userid !== userId || ctx.tenantid !== tenantId) throw Error('Identity mismatch');
    if (service) window.handlers.openService({ serviceCode: service, type: { needSkipFilter: true } });
    return true;
  }, { origin, tenantId: binding.tenantId, userId: binding.userId, service }).catch(err => {
    if (String(err?.message || '').includes('Identity mismatch')) throw err;
    return false;
  });
  if (fast) return;
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
  await until(page, async ({ tenantId, userId, service }) => {
    if (!window.diworkContext || !window.handlers?.openService || !document.querySelector("button")) return false;
    const ctx = await window.diworkContext();
    if (!ctx?.userid) return false;
    if (ctx.userid !== userId || ctx.tenantid !== tenantId) throw Error('Identity mismatch');
    if (service) window.handlers.openService({ serviceCode: service, type: { needSkipFilter: true } });
    return true;
  }, 'workbench', { ...binding, service });
}

async function documents(page, binding) {
  await workbench(page, binding, 'ipass0010');
  const source = await until(page, async () => {
    const urls = performance.getEntriesByType('resource').map(e => e.name);
    const list = urls.find(u => u.includes('/openPortal/api/listIntegrateSys?'));
    const group = urls.find(u => u.includes('/openPortal/api/groupApiByApiClassify?'));
    if (!list || !group) return false;
    const { data } = await (await fetch(list)).json();
    return { group, nodes: data.flatMap(root => root.children.map(p => ({
      domain: p.name, modules: p.children.map(n => ({ id: n.id, type: n.type, name: n.name }))
    }))) };
  }, 'document tree');
  const docs = [];
  for (const { domain, modules } of source.nodes) {
    const lists = await page.evaluate(async ({ modules, group }) => Promise.all(modules.map(async node => {
      const url = new URL(group);
      url.searchParams.set('domainAppCode', node.id);
      url.searchParams.set('treeNodeType', node.type);
      const result = await (await fetch(url)).json();
      if (!result.success) throw Error('Document group failed: ' + node.id);
      return result.data.flatMap(g => g.apiList.map(a => ({
        apiId: a.apiId, name: a.apiName, group: g.name, deprecated: a.deprecated
      })));
    })), { modules, group: source.group });
    lists.forEach((rows, i) => {
      for (const row of rows) docs.push({ ...row, domain, module: modules[i].name });
    });
  }
  if (!docs.length) throw Error('Empty document catalog');
  return docs;
}

async function apps(page, binding, reading = false) {
  await workbench(page, binding, 'ipass0012');
  // During cold startup the portal can drop the first panel selection.
  // Only reselect the read panel, once, within the original deadline and
  // before choosing an application or preparing any business request.
  const reopen = reading ? () => page.evaluate(async ({ origin, tenantId, userId }) => {
    if (location.origin !== origin || document.readyState !== 'complete' ||
        !window.diworkContext || !window.handlers?.openService ||
        document.querySelector('input[type="password"],[role="dialog"],.wui-modal,.wui-message-error,.ant-modal')) return;
    const ctx = await window.diworkContext();
    if (ctx?.userid !== userId || ctx.tenantid !== tenantId) throw Error('Identity mismatch');
    window.handlers.openService({ serviceCode: 'ipass0012', type: { needSkipFilter: true } });
  }, { origin: new URL(binding.origin || 'https://global.yonyoucloud.com').origin,
    tenantId: binding.tenantId, userId: binding.userId }) : undefined;
  return until(page, () => {
    const rows = [...document.querySelectorAll('.fixedDataTableCellGroupLayout_cellGroup')]
      .filter(n => n.offsetWidth && n.querySelector('a[title]') && n.children.length === 7);
    if (!rows.length) return false;
    if (document.querySelector('.wui-pagination-next:not(.disabled)')) throw Error('Multiple application pages');
    return rows.filter(n => /^(Enable|启用)$/.test(n.children[2].innerText)).map(n => n.querySelector('a').innerText);
  }, 'API Call applications', undefined, 16000, reopen);
}

async function authorize(page, name, collect) {
  await page.evaluate(name => {
    const links = [...document.querySelectorAll('a[title]')].filter(a => a.offsetWidth && a.innerText === name);
    if (links.length !== 1) throw Error('Application not unique');
    const e = links[0].closest('.fixedDataTableRowLayout_body').querySelector('.uf-ellipsis');
    e.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  }, name);
  const captureId = collect ? randomUUID() : null;
  await until(page, captureId => {
    const link = [...document.querySelectorAll('li')].find(e => e.offsetWidth && /^(API Authorization|API授权)$/.test(e.innerText));
    if (!link) return false;
    if (captureId) {
      // Reopening a service may reuse the same document. Neither a prior
      // list nor its late response can satisfy this application's read.
      const capture = { id: captureId };
      window.__grantCapture = capture;
      // Use the portal's own signed list request. Retain only non-secret metadata.
      const proto = XMLHttpRequest.prototype;
      const { open, send } = proto;
      const requests = new WeakSet();
      proto.open = function(method, url, ...rest) {
        if (new URL(url, location.href).pathname.endsWith('/listAuthApisByApp')) requests.add(this);
        return open.call(this, method, url, ...rest);
      };
      proto.send = function(body) {
        if (requests.has(this)) {
          Object.assign(proto, { open, send });
          body = JSON.stringify({ ...JSON.parse(body), pageIndex: 1, pageSize: 2000 });
          this.addEventListener('load', () => {
            const { data } = JSON.parse(this.responseText);
            capture.list = { total: data.totalElements, rows: data.content.map(r => ({
              apiId: r.apiId, name: r.apiName, path: r.completeProxyUrl?.split('?')[0],
              published: r.publishStatus, discarded: r.discarded
            })) };
          });
        }
        return send.call(this, body);
      };
    }
    link.click();
    return true;
  }, 'API Authorization', captureId);
  if (!collect) return;
  const { total, rows } = await until(page, id => {
    const capture = window.__grantCapture;
    if (capture?.id !== id || !capture.list) return false;
    delete window.__grantCapture;
    return capture.list;
  }, 'grant list', captureId, 75000);
  if (total !== rows.length || new Set(rows.map(r => r.apiId)).size !== total) throw Error('Incomplete grant list');
  return rows;
}

async function sync(page, { binding, file }) {
  const docs = await documents(page, binding);
  const names = await apps(page, binding);
  const applications = [];
  for (const application of names) {
    if (applications.length) await apps(page, binding);
    const rows = await authorize(page, application, true);
    applications.push({ application, rows });
  }
  const items = mergeCatalog(docs, applications);
  const summary = { asOf: new Date().toISOString(), documents: new Set(docs.map(x => x.apiId)).size,
    applications: applications.map(a => ({ name: a.application, count: a.rows.length })),
    registered: items.length, granted: items.filter(x => x.grants.length).length };
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID();
  await fs.writeFile(temp, JSON.stringify({ summary, items }));
  await fs.rename(temp, file);
  return summary;
}

async function definitions(page, ids, full = false) {
  return page.evaluate(async ({ ids, full }) => Promise.all(ids.map(async id => {
    const url = '/iuap-ipaas-base/openPortal/api/getByVersion/' + encodeURIComponent(id) +
      '/running?forTest=true&type=originalIsv&isAjax=1';
    const { code, data } = await (await fetch(url)).json();
    if (String(code) !== '200' || data?.id !== id) throw Error('Definition unavailable: ' + id + ' / ' + code);
    const def = { apiId: id, name: data.name, method: data.httpRequestType, path: data.completeProxyUrl,
      contentType: data.contentType, apiType: data.apiType, published: data.publishStatus };
    if (!full) return def;
    const fields = list => (list || []).map(p => ({ name: p.name, type: p.paramType, array: p.array,
      required: p.required, ...(p.children?.length ? { children: fields(p.children) } : {}) }));
    return { ...def, request: fields(data.paramDTOS), query: fields(data.queryParamDTOS),
      ...(full === true && { response: fields(data.paramReturnDTOS) }) };
  })), { ids, full });
}

async function indexContracts(page, catalog, file) {
  const rows = catalog.items.filter(row => row.grants.length);
  const counts = { query: 0, write: 0, unclassified: 0, unpublished: 0 };
  for (let i = 0; i < rows.length; i += 6) {
    const batch = rows.slice(i, i + 6);
    const defs = await definitions(page, batch.map(row => row.apiId));
    for (const [index, row] of batch.entries()) {
      const def = contract(defs[index]);
      if (row.grants.some(g => g.path !== def.path || g.published !== def.published))
        throw Error('Stale grant; refresh the catalog: ' + row.apiId);
      row.contract = def;
      counts[def.published ? def.kind : 'unpublished']++;
    }
  }
  const current = JSON.parse(await fs.readFile(file, 'utf8'));
  if (current.summary.asOf !== catalog.summary.asOf) throw Error('Catalog changed during indexing');
  catalog.summary.index = { at: new Date().toISOString(), total: rows.length, ...counts };
  const temp = file + '.' + randomUUID();
  await fs.writeFile(temp, JSON.stringify(catalog));
  await fs.rename(temp, file);
  return catalog.summary.index;
}

// Sign only the official selfAppAuth challenge. Never return a key, secret or
// reusable session to the caller or write one to an execution artifact.
export async function prepare(page, { binding, application, apiId, path, publicKey, withRequest }) {
  if (!publicKey) {
    // Token is already cached; only verify the bound workbench session and live API definition.
    await workbench(page, binding);
    const [def] = await definitions(page, [apiId], withRequest ? 'request' : false);
    if (def.path !== path || !def.published) throw Error('Publication or path changed');
    return { definition: def };
  }
  const names = await apps(page, binding, withRequest);
  if (names.filter(n => n === application).length !== 1) throw Error('Enabled application not unique');
  const [def] = await definitions(page, [apiId], withRequest ? 'request' : false);
  if (def.path !== path || !def.published) throw Error('Publication or path changed');
  await page.evaluate(name => {
    const link = [...document.querySelectorAll('a[title]')].find(a => a.offsetWidth && a.innerText === name);
    link.click();
  }, application);
  const signed = await until(page, async ({ application, publicKey }) => {
    const labels = [...document.querySelectorAll('label')].filter(n => n.offsetWidth);
    const field = pattern => labels.find(n => pattern.test(n.innerText))?.parentElement.parentElement
      .querySelector('.wui-form-item-control');
    const name = field(/^(Authorization Name|授权名称)$/);
    const secret = field(/^AppSecret$/);
    const appKey = field(/^AppKey$/)?.innerText.trim();
    if (!name || !secret || !appKey) return false;
    if (name.innerText.trim() !== application) throw Error('Application mismatch');
    const toggle = secret.querySelector('i.auth-key-icon');
    const masked = () => secret.innerText.includes('*');
    if (!toggle || !masked()) throw Error('Expected masked application binding');
    const enc = new TextEncoder();
    const subtle = crypto.subtle;
    const recipient = await subtle.importKey('spki', Uint8Array.from(atob(publicKey), c => c.charCodeAt(0)),
      { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    try {
      toggle.click();
      for (let i = 0; i < 30 && masked(); i++) await new Promise(r => setTimeout(r, 100));
      if (masked() || !secret.innerText.trim()) throw Error('Application signing unavailable');
      const key = await subtle.importKey('raw', enc.encode(secret.innerText.trim()),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const timestamp = String(Date.now());
      const bytes = await subtle.sign('HMAC', key, enc.encode('appKey' + appKey + 'timestamp' + timestamp));
      const signature = btoa(String.fromCharCode(...new Uint8Array(bytes)));
      const encrypted = await subtle.encrypt('RSA-OAEP', recipient, enc.encode(JSON.stringify({ appKey, timestamp, signature })));
      return { proof: btoa(String.fromCharCode(...new Uint8Array(encrypted))) };
    } finally {
      if (!masked()) secret.querySelector('i.auth-key-icon').click();
      [...document.querySelectorAll('button')].find(n => n.offsetWidth && /^(Close|关闭)$/.test(n.innerText))?.click();
    }
  }, 'application signing', { application, publicKey });
  return { ...signed, definition: def };
}

export async function perform(page, input) {
  const { binding, action, apiId, apiIds, file } = input;
  if (action === 'sync') return sync(page, input);
  const catalog = JSON.parse(await fs.readFile(file, 'utf8'));
  if (action === 'index') {
    await workbench(page, binding);
    return indexContracts(page, catalog, file);
  }
  if (action === 'describe') {
    const ids = apiIds?.length ? [...new Set(apiIds)] : [apiId];
    for (const id of ids) {
      if (!catalog.items.some(row => row.apiId === id)) throw Error('API not in catalog: ' + id);
    }
    await workbench(page, binding);
    const defs = await definitions(page, ids, true);
    const enriched = defs.map(def => ({ ...def, ...contract(def) }));
    return apiIds?.length ? { definitions: enriched } : enriched[0];
  }
  throw Error('Unknown portal operation');
}
export { apps, authorize, definitions, until };
