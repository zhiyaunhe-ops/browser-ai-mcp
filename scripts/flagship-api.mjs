import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mergeCatalog } from '../src/flagship-openapi.js';
import { project } from '../src/query-projection.js';

async function until(page, probe, label, arg, timeout = 16000) {
  const end = Date.now() + timeout;
  do {
    const result = await page.evaluate(probe, arg ?? null);
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 160));
  } while (Date.now() < end);
  throw Error('Not confirmed: ' + label);
}

async function workbench(page, binding, service) {
  await page.goto(binding.origin || 'https://global.yonyoucloud.com/', { waitUntil: 'domcontentloaded' });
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

async function apps(page, binding) {
  await workbench(page, binding, 'ipass0012');
  return until(page, () => {
    const rows = [...document.querySelectorAll('.fixedDataTableCellGroupLayout_cellGroup')]
      .filter(n => n.offsetWidth && n.querySelector('a[title]') && n.children.length === 7);
    if (!rows.length) return false;
    if (document.querySelector('.wui-pagination-next:not(.disabled)')) throw Error('Multiple application pages');
    return rows.filter(n => /^(Enable|启用)$/.test(n.children[2].innerText)).map(n => n.querySelector('a').innerText);
  }, 'API Call applications');
}

async function authorize(page, name, collect) {
  await page.evaluate(name => {
    const links = [...document.querySelectorAll('a[title]')].filter(a => a.offsetWidth && a.innerText === name);
    if (links.length !== 1) throw Error('Application not unique');
    const e = links[0].closest('.fixedDataTableRowLayout_body').querySelector('.uf-ellipsis');
    e.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  }, name);
  await until(page, collect => {
    const link = [...document.querySelectorAll('li')].find(e => e.offsetWidth && /^(API Authorization|API授权)$/.test(e.innerText));
    if (!link) return false;
    if (collect) {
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
            window.__grantPage = { total: data.totalElements, rows: data.content.map(r => ({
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
  }, 'API Authorization', collect);
}

async function sync(page, { binding, file }) {
  const docs = await documents(page, binding);
  const names = await apps(page, binding);
  const applications = [];
  for (const application of names) {
    if (applications.length) await apps(page, binding);
    await authorize(page, application, true);
    const { total, rows } = await until(page, () => window.__grantPage, 'grant list', null, 75000);
    if (total !== rows.length || new Set(rows.map(r => r.apiId)).size !== total) throw Error('Incomplete grant list');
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

async function definition(page, apiId) {
  return page.evaluate(async id => {
    const url = '/iuap-ipaas-base/openPortal/api/getByVersion/' + encodeURIComponent(id) +
      '/running?forTest=true&type=originalIsv&isAjax=1';
    const { code, data } = await (await fetch(url)).json();
    if (String(code) !== '200' || data?.id !== id) throw Error('Definition unavailable: ' + code);
    const fields = list => (list || []).map(p => ({ name: p.name, type: p.paramType,
      required: p.required, ...(p.children?.length ? { children: fields(p.children) } : {}) }));
    return { apiId: id, name: data.name, method: data.httpRequestType, path: data.completeProxyUrl,
      published: data.publishStatus, request: fields(data.paramDTOS), query: fields(data.queryParamDTOS),
      response: fields(data.paramReturnDTOS) };
  }, apiId);
}


async function debug(page, { apiId, data }, grant, method) {
  await until(page, path => {
    const n = [...document.querySelectorAll('input')].find(x => x.offsetWidth && /API name|API名称/i.test(x.placeholder));
    if (!n) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(n, path);
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    return true;
  }, 'API filter', grant.path);
  await until(page, name => {
    const buttons = [...document.querySelectorAll('button')].filter(n => n.offsetWidth &&
      /^(Debug|调试)$/.test(n.innerText) &&
      n.closest('.fixedDataTableRowLayout_body')?.innerText.split('\n')[0] === name);
    if (buttons.length !== 1) return false;
    buttons[0].click();
    return true;
  }, 'unique API row', grant.name);
  await until(page, ({ apiId, method, data, path }) => {
    const button = [...document.querySelectorAll('button')].find(n => n.offsetWidth &&
      /^(API Debugging|API调试)$/.test(n.innerText));
    if (!button || ![...document.querySelectorAll('input')].some(n => n.offsetWidth && n.value.length > 100)) return false;
    const proto = XMLHttpRequest.prototype;
    const { open, send } = proto;
    const requests = new WeakSet();
    proto.open = function(verb, url, ...rest) {
      const target = new URL(url, location.href);
      if (target.origin === location.origin && target.pathname === '/iuap-ipaas-base/ucgManage/baseapi/api/test') {
        requests.add(this);
      }
      return open.call(this, verb, url, ...rest);
    };
    proto.send = function(body) {
      if (!requests.has(this)) return send.call(this, body);
      Object.assign(proto, { open, send });
      const req = JSON.parse(body);
      if (req.apiId !== apiId || req.requestType !== method ||
          new URL(req.apiUrl, location.href).pathname !== path) {
        window.__apiReceipt = { error: 'Debug target mismatch' };
        this.abort();
        return;
      }
      req.body = JSON.stringify(data);
      this.addEventListener('load', () => {
        const r = JSON.parse(this.responseText);
        if (!r.success) { window.__apiReceipt = { error: 'Portal error ' + r.code }; return; }
        const response = r.data.response;
        const result = typeof response === 'string' ? JSON.parse(response) : response;
        window.__apiReceipt = String(result.code) === '200'
          ? { data: result.data, responseMs: r.data.responseTime }
          : { error: 'OpenAPI error ' + result.code };
      });
      return send.call(this, JSON.stringify(req));
    };
    button.click();
    return true;
  }, 'API Debugging', { apiId, method, data, path: grant.path });
  const receipt = await until(page, () => {
    const receipt = window.__apiReceipt;
    delete window.__apiReceipt;
    return receipt;
  }, 'API result', null, 45000);
  if (receipt.error) throw Error(receipt.error);
  return receipt;
}

export async function perform(page, input) {
  const { binding, action, apiId, file, application } = input;
  if (action === 'sync') return sync(page, input);
  const catalog = JSON.parse(await fs.readFile(file, 'utf8'));
  const item = catalog.items.find(row => row.apiId === apiId);
  if (!item) throw Error('API not in catalog');
  if (action === 'describe') {
    await workbench(page, binding);
    return definition(page, apiId);
  }
  const grants = item.grants.filter(g => g.published && !g.discarded && (!application || application === g.application));
  if (grants.length !== 1) throw Error('Select one published application grant');
  const grant = grants[0];
  if (!/\/(list|page_list|query|pageQuery|batchQueryDetail|queryList|batchQuery|detail|page|listPage)$/i.test(grant.path))
    throw Error('Only known read operations can run');
  await apps(page, binding);
  const def = await definition(page, apiId);
  if (def.path !== grant.path || !def.published || def.method !== 'POST') throw Error('Expected a published POST query');
  await authorize(page, grant.application, false);
  const { data, responseMs } = await debug(page, input, grant, def.method);
  const rowsAt = input.rowsAt ?? (Array.isArray(data?.recordList) ? 'recordList' : undefined);
  const pagination = {};
  for (const key of ['pageIndex', 'pageSize', 'recordCount', 'pageCount']) {
    if (data?.[key] != null) pagination[key] = data[key];
  }
  return { apiId, responseMs, pagination, ...project(data, { ...input, rowsAt }) };
}
