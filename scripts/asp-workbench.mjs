export const workbench = 'https://global.yonyoucloud.com/';
const workbenchOrigin = 'https://global.yonyoucloud.com';
const workbenchRoutePattern = /^https:\/\/global\.yonyoucloud\.com\/(?:$|index\.html(?:[?#]|$)|[?#])/;
const tenantTitle = 'All SEASONS PROPERTY CO., LTD';
const workbenchSearch = 'input[placeholder="人员/服务等"], input[placeholder="Personnel/Service, etc."], input[class*="searchInput--"]';
const nodePath = '/iuap-apcom-workbench/service/getServiceInfoWithDetail';
const templateNode = { nodeName: 'UI模板', nodeCode: 'GZTTMP011' };

export function isWorkbenchRoute(url) {
  return typeof url === 'string' && workbenchRoutePattern.test(url);
}

async function waitFor(read, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  return null;
}

async function ready(page) {
  const currentUrl = await page.url();
  if (!isWorkbenchRoute(currentUrl)) await page.goto(workbench);
  const matches = await waitFor(() => page.evaluate(({ search, origin, title }) => {
    const sameOrigin = location.origin === origin || location.href.startsWith(origin + '/');
    const onRoot = location.pathname === '/' || location.pathname === '/index.html';
    const titleOk = document.title === title || document.title.trim().toLowerCase().includes('all seasons property');
    return sameOrigin && onRoot && titleOk && !!document.querySelector(search);
  }, { search: workbenchSearch, origin: workbenchOrigin, title: tenantTitle }), 45000);
  if (!matches) {
    let diag = '';
    try {
      const state = await page.evaluate(search => ({
        url: location.href,
        title: document.title,
        hasSearch: !!document.querySelector(search),
      }), workbenchSearch);
      if (state && typeof state === 'object') {
        diag = ` (observed url=${state.url}, title=${state.title}, hasSearch=${state.hasSearch})`;
      }
    } catch { /* best-effort diagnostic */ }
    throw new Error('Expected the All Seasons Property workbench' + diag);
  }
}

function nodeCodes({ nodeName, nodeCode }) {
  const codes = [...document.querySelectorAll('[fieldid="nav-node"][id^="degree4th-"]')]
    .filter(element => element.title === nodeName)
    .map(element => element.id.slice('degree4th-'.length));
  return [...new Set(codes)].filter(code => !nodeCode || nodeCode === code);
}

async function openNativeNode({ path, nodeName, nodeCode }) {
  if (typeof window.jDiwork?.openService !== 'function') return { fallbackReason: 'native_navigation_unavailable' };
  const url = path + '?' + new URLSearchParams({ serviceCode: nodeCode, serviceType: '0' });
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json', isAjax: 'true' },
      signal: AbortSignal.timeout(8000) });
    const request = { method: 'GET', path, httpStatus: response.status };
    if (!response.ok) return { request, fallbackReason: 'service_request_failed' };
    const body = await response.json();
    if (typeof body.status === 'number') request.businessStatus = body.status;
    const isTemplateNode = nodeCode === 'GZTTMP011' && (nodeName === 'UI模板' || nodeName === 'UI Template');
    if (body.status !== 1 || body.data?.serviceCode !== nodeCode ||
        (!isTemplateNode && body.data?.serviceName !== nodeName)) {
      return { request, fallbackReason: 'service_identity_unconfirmed' };
    }
    window.jDiwork.openService(nodeCode);
    return { request };
  } catch {
    return { fallbackReason: 'service_request_failed' };
  }
}

export async function observeOpenNode(_task, page, { nodeName, nodeCode }) {
  const rendered = await page.evaluate(({ nodeName, nodeCode }) => {
    const content = nodeCode ? document.getElementById(nodeCode) : null;
    if ((nodeCode === 'GZTTMP011' || nodeCode === 'GZTTMP012') && content?.getClientRects().length) {
      const activeTab = [...document.querySelectorAll('[class*="navLi--"].active > p[title]')]
        .find(tab => tab.getClientRects().length);
      if (!activeTab) return true;
      if (activeTab.title === nodeName || (nodeCode === 'GZTTMP011' && /UI\s*Template|UI模板/i.test(activeTab.title))) return true;
    }
    const active = [...document.querySelectorAll('[class*="navLi--"].active > p[title]')]
      .find(tab => tab.title === nodeName && tab.getClientRects().length);
    if (!active) return false;
    if (!nodeCode) return true;
    if (nodeCode === 'GZTTMP011' || nodeCode === 'GZTTMP012') return !!content?.getClientRects().length;
    if (content?.getClientRects().length) return true;
    // The workbench's active tab model carries the service code separately from its label.
    const element = active.parentElement;
    const key = Object.keys(element).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    for (let fiber = element[key]; fiber; fiber = fiber.return) {
      const code = fiber.memoizedProps?.['data-id'];
      if (typeof code === 'string') return code === nodeCode;
    }
    return false;
  }, { nodeName, nodeCode });
  return { nodeName, ...(nodeCode ? { nodeCode } : {}), rendered };
}

export async function openNode(task, page, input) {
  const { nodeName } = input;
  await ready(page);
  const codes = await page.evaluate(nodeCodes, input);
  if (codes.length > 1) return { status: 'ambiguous_node', nodeName, candidates: codes, rendered: false };
  const isTemplateName = nodeName === templateNode.nodeName || /^UI\s*Template$/i.test(nodeName);
  const nodeCode = codes[0] ?? input.nodeCode ?? (isTemplateName ? templateNode.nodeCode : undefined);
  const target = { nodeName, ...(nodeCode ? { nodeCode } : {}) };
  const observe = async () => {
    const result = await observeOpenNode(task, page, target);
    return result.rendered ? result : null;
  };
  const native = nodeCode ? await page.evaluate(openNativeNode, { path: nodePath, ...target })
    : { fallbackReason: 'node_missing_from_catalog' };
  if (!native.fallbackReason) {
    const observed = await waitFor(observe, 12000);
    if (observed) return { ...observed, status: 'opened', transport: 'api', request: native.request };
    native.fallbackReason = 'native_navigation_unconfirmed';
  }

  let found;
  if (input.nodeCode) {
    found = await page.evaluate(({ nodeCode, nodeName }) => {
      const entry = document.getElementById('degree4th-' + nodeCode);
      if (entry?.title !== nodeName || entry.getAttribute('fieldid') !== 'nav-node') return 0;
      entry.click();
      return 1;
    }, target);
  } else {
    // The global search supplies the entry for nodes absent from the catalog.
    await page.fill(workbenchSearch, nodeName);
    found = await waitFor(() => page.evaluate(name => {
      const entries = [...document.querySelectorAll('.service-search-com-workbench p.name')]
        .filter(entry => entry.textContent.trim() === name && entry.getClientRects().length);
      if (entries.length === 1) entries[0].click();
      return entries.length;
    }, nodeName), 10000);
  }
  if (found !== 1) return { status: found ? 'ambiguous_node' : 'node_not_found', ...target, rendered: false, ...native };
  const observed = await waitFor(observe, 25000);
  return { ...target, status: observed ? 'opened' : 'node_unconfirmed', rendered: !!observed, transport: 'ui', ...native };
}

const defaultDocument = '通用报销单';

async function until(read, description) {
  const result = await waitFor(read, 45000);
  if (result === null) throw new Error('Timed out waiting for ' + description);
  return result;
}

function documentNodes(input) {
  const list = document.querySelector('#GZTTMP011');
  const nodes = [...list.querySelectorAll('.wui-tree .tree-node-title[title]')];
  const empty = list.querySelector('.search-tree-out-container .wui-empty-description, .search-tree-out-container .wui-empty');
  const emptyText = empty?.textContent.trim() ?? '';
  if (/^(?:搜索无结果|No\s+(?:search\s+)?results?|No\s+Data|暂无数据)$/i.test(emptyText) || (empty && nodes.length === 0)) {
    return input.openPosition === undefined ? [] : false;
  }
  const query = input.documentName.toLowerCase();
  const kwInput = list.querySelector('input[placeholder="请输入关键字"], input[placeholder*="keyword" i], .search-tree-out-container input');
  const kwMatches = kwInput?.value?.trim().toLowerCase() === query;
  const filtered = nodes.some(node => node.querySelector('.high-light')?.textContent.toLowerCase() === query) ||
    (kwMatches && nodes.some(node => node.title.toLowerCase() === query));
  if (!filtered) return false;
  const matches = [];
  for (const node of nodes) {
    const leaf = node.closest('li');
    if (!leaf.classList.contains('wui-tree-treenode-leaf') || node.title.toLowerCase() !== query) continue;
    const documentPath = [];
    for (let li = leaf; li; li = li.parentElement.closest('li')) {
      documentPath.unshift(li.querySelector(':scope > div .tree-node-title').title);
    }
    if (input.documentPath && (input.documentPath.length !== documentPath.length ||
        input.documentPath.some((name, index) => name !== documentPath[index]))) continue;
    const link = node.closest('a');
    if (input.openPosition === link.getAttribute('pos')) {
      const state = { startedAt: performance.now(), loaded: false };
      state.observer = new PerformanceObserver(entries => {
        state.loaded ||= entries.getEntries().some(entry => entry.startTime >= state.startedAt &&
          new URL(entry.name, location.href).pathname === '/iuap-metadata-ui/template/manage/listTenantTemplates' &&
          entry.responseStatus === 200);
      });
      state.observer.observe({ type: 'resource' });
      list[Symbol.for('asp-template-list-load')] = state;
      // Re-clicking a selected leaf deselects it. Only reuse its grid when
      // this visit independently resolved the target in the tenant catalog.
      if (input.verifiedTemplateId && link.closest('.wui-tree-treenode-selected')) state.loaded = true;
      else link.click();
      return true;
    }
    matches.push({ documentName: node.title, documentPath, position: link.getAttribute('pos') });
  }
  return input.openPosition === undefined ? matches : false;
}

export function matchesTemplateFilterTags({ terminalTag, orgTag, viewTag, view }) {
  if (!terminalTag || !orgTag || !viewTag || !view) return false;
  const pcOk = /^(?:终端类型|Terminal\s*Type)\s*[:：]\s*PC$/i.test(terminalTag);
  const orgOk = /^(?:组织管理|Org(?:anization)?(?:\s*Management)?)\s*[:：]\s*(?:企业账号级|Enterprise(?:\s*Account)?(?:\s*Level)?|Tenant(?:\s*Level)?)$/i.test(orgTag);
  const escapedView = view.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const viewOk = new RegExp('^(?:页面类型|Page\\s*Type)\\s*[:：]\\s*' + escapedView + '$', 'i').test(viewTag);
  return pcOk && orgOk && viewOk;
}

function templateListState({ position, pageType, verifiedTemplateId }) {
  const list = document.querySelector('#GZTTMP011');
  const selected = list.querySelector('.wui-tree-treenode-selected > div > a');
  if (selected?.getAttribute('pos') !== position) return false;
  // The selected filters can render before the tenant-template list is refreshed.
  const state = list[Symbol.for('asp-template-list-load')];
  if (!state?.loaded) return false;
  const tag = key => list.querySelector('[fieldid="mdd_templatelist|showSearchCommon|' + key + '"] .wui-tag-text')?.textContent.trim();
  const selector = '[fieldid^="GZTTMP011|viewtype|"]';
  const view = list.querySelector(selector + '.wui-tag-selected')?.textContent.trim();
  const terminalTag = tag('terminaltype') ?? '';
  const orgTag = tag('org') ?? '';
  const viewTag = tag('viewtype') ?? '';
  const pcOk = /^(?:终端类型|Terminal\s*Type)\s*[:：]\s*PC$/i.test(terminalTag);
  const orgOk = /^(?:组织管理|Org(?:anization)?(?:\s*Management)?)\s*[:：]\s*(?:企业账号级|Enterprise(?:\s*Account)?(?:\s*Level)?|Tenant(?:\s*Level)?)$/i.test(orgTag);
  const escapedView = (view ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const viewOk = Boolean(view) && new RegExp('^(?:页面类型|Page\\s*Type)\\s*[:：]\\s*' + escapedView + '$', 'i').test(viewTag);
  // Missing org pill: allow scanning only for a tenant-catalog ID.
  // The exact ID must still be found in the virtual grid before opening.
  if (!pcOk || !(orgOk || (!orgTag && verifiedTemplateId)) || !viewOk) return false;
  if (!list.querySelector('.columnkey-tplId[role=gridcell], .noDataHelper .wui-empty')) return false;
  // The PC terminal also offers options explicitly labeled as mobile pages.
  const options = [...list.querySelectorAll(selector)].map(element => ({ element, name: element.textContent.trim() }))
    .filter(({ name }) => !/[(（](?:移动端|Mobile)[)）]$/i.test(name));
  const requested = pageType ?? view;
  const option = options.find(({ name }) => name === requested);
  if (!option) return { status: 'page_type_not_found', candidates: options.map(({ name }) => name) };
  if (view === requested) return { pageType: view };
  if (state.pageTypeRequested) return false;
  state.pageTypeRequested = true;
  state.startedAt = performance.now();
  state.loaded = false;
  option.element.click();
  return false;
}

export async function openTemplateList(task, page, input, nodeReady = false, verifiedTemplateId) {
  if (!nodeReady) {
    const opened = await openNode(task, page, { nodeName: 'UI模板', nodeCode: templateNode.nodeCode });
    if (opened.status !== 'opened') return opened;
  }
  const keyword = '#GZTTMP011 input[placeholder="请输入关键字"], #GZTTMP011 input[placeholder*="keyword" i], #GZTTMP011 .search-tree-out-container input';
  const treeReady = await waitFor(() => page.evaluate(s => !!document.querySelector(s) &&
    !!document.querySelector('#GZTTMP011 .wui-tree .tree-node-title[title]'), keyword), 45000);
  if (!treeReady) {
    let diag = '';
    try {
      const state = await page.evaluate(s => ({
        url: location.href,
        hasContainer: !!document.querySelector('#GZTTMP011'),
        hasInput: !!document.querySelector(s),
        treeCount: document.querySelectorAll('#GZTTMP011 .wui-tree .tree-node-title[title]').length,
        activeTab: [...document.querySelectorAll('[class*="navLi--"].active > p[title]')].map(e => e.title),
      }), keyword);
      if (state && typeof state === 'object') {
        diag = ` (observed ${JSON.stringify(state)})`;
      }
    } catch { /* best-effort diagnostic */ }
    throw new Error('Timed out waiting for template tree' + diag);
  }
  const documentName = input.documentName ?? input.documentPath?.at(-1) ?? defaultDocument;
  const documentQuery = { documentName, documentPath: input.documentPath };
  await page.fill(keyword, documentName);
  if (typeof page.press === 'function') {
    await page.press(keyword, 'Enter').catch(() => {});
  }
  const documents = await waitFor(() => page.evaluate(documentNodes, documentQuery), 45000);
  if (documents === null) {
    let diag = '';
    try {
      const state = await page.evaluate(s => {
        const list = document.querySelector('#GZTTMP011');
        const kw = list?.querySelector(s)?.value ?? null;
        const leaves = [...(list?.querySelectorAll('.wui-tree .wui-tree-treenode-leaf .tree-node-title[title]') || [])]
          .slice(0, 10).map(n => n.title);
        const emptyText = list?.querySelector('.search-tree-out-container .wui-empty-description, .search-tree-out-container .wui-empty')?.textContent?.trim() ?? null;
        return { keywordValue: kw, leafCount: leaves.length, sampleLeaves: leaves, emptyText };
      }, keyword);
      if (state && typeof state === 'object') diag = ` (observed ${JSON.stringify(state)})`;
    } catch { /* best-effort diagnostic */ }
    throw new Error('Timed out waiting for filtered template tree' + diag);
  }
  if (documents.length !== 1) {
    let candidates = documents.map(({ documentName, documentPath }) => ({ documentName, documentPath }));
    if (documents.length === 0) {
      try {
        const leaves = await page.evaluate(fetchLeftTreeLeaves, { serviceCode: templateNode.nodeCode });
        if (Array.isArray(leaves) && leaves.length) {
          candidates = rankDocumentCandidates(leaves, { documentName });
        }
      } catch { /* best-effort candidate hints */ }
    }
    return { status: documents.length ? 'ambiguous_document' : 'document_not_found', documentName, candidates };
  }
  const [{ position, documentPath }] = documents;
  try {
    await until(() => page.evaluate(documentNodes, { ...documentQuery, openPosition: position, verifiedTemplateId }),
      'document selection for ' + documentName);
    const selection = await waitFor(() => page.evaluate(templateListState, { position, pageType: input.pageType, verifiedTemplateId }), 45000);
    if (selection === null) {
      let diag = '';
      try {
        const state = await page.evaluate(() => {
          const list = document.querySelector('#GZTTMP011');
          const tag = k => list?.querySelector('[fieldid="mdd_templatelist|showSearchCommon|' + k + '"] .wui-tag-text')?.textContent?.trim() ?? null;
          const view = list?.querySelector('[fieldid^="GZTTMP011|viewtype|"].wui-tag-selected')?.textContent?.trim() ?? null;
          return {
            selectedPos: list?.querySelector('.wui-tree-treenode-selected > div > a')?.getAttribute('pos') ?? null,
            terminaltype: tag('terminaltype'), org: tag('org'), viewtype: tag('viewtype'), selectedView: view,
            gridCells: list?.querySelectorAll('.columnkey-tplId[role=gridcell]').length ?? 0,
          };
        });
        if (state && typeof state === 'object') diag = ` (observed ${JSON.stringify(state)})`;
      } catch { /* best-effort diagnostic */ }
      throw new Error('Timed out waiting for enterprise PC templates for ' + documentName + diag);
    }
    return { documentName, documentPath, ...selection };
  } finally {
    await page.evaluate(() => {
      const list = document.querySelector('#GZTTMP011');
      const key = Symbol.for('asp-template-list-load');
      if (list?.[key]) {
        list[key].observer.disconnect();
        delete list[key];
      }
    });
  }
}

const documentSynonymGroups = [
  ['通用', '一般', 'general'],
  ['报销', '费用', 'expense', 'reimbursement', 'claim'],
  ['差旅', '出差', 'travel', 'trip', 'business trip'],
  ['借款', '借支', 'loan', 'borrow'],
  ['还款', 'repay', 'repayment'],
  ['预付', 'advance', 'prepay', 'prepayment'],
  ['付款', '支付', 'payment', 'pay'],
  ['招待', '业务招待', 'entertainment', 'hospitality'],
  ['福利', 'welfare', 'benefit'],
  ['押金', '保证金', 'deposit'],
  ['佣金', 'commission'],
  ['申请', 'application', 'request'],
  ['凭证', 'voucher'],
  ['合同', 'contract'],
  ['采购', 'purchase', 'procurement'],
  ['销售', 'sales', 'order'],
  ['资产', 'asset'],
  ['发票', 'invoice'],
];

export function rankDocumentCandidates(leaves, { documentName, limit = 15 } = {}) {
  if (!Array.isArray(leaves) || !leaves.length) return [];
  const rawQuery = String(documentName || '').trim().toLowerCase();
  const queryTokens = new Set();
  for (const token of rawQuery.split(/[\s\-_/()（）【】[\]:：,，.]+/).filter(t => t.length >= 2)) {
    queryTokens.add(token);
  }
  const activeGroups = documentSynonymGroups.filter(group =>
    group.some(term => rawQuery.includes(term) || queryTokens.has(term)));
  const scored = [];
  for (const leaf of leaves) {
    const name = String(leaf?.documentName || '');
    const path = Array.isArray(leaf?.documentPath) ? leaf.documentPath : [name];
    if (!name) continue;
    const lowerName = name.toLowerCase();
    const lowerPath = path.join(' / ').toLowerCase();
    let score = 0;
    if (rawQuery && lowerName.includes(rawQuery)) score += 20;
    if (rawQuery && rawQuery.includes(lowerName) && lowerName.length >= 2) score += 12;
    for (const token of queryTokens) {
      if (lowerName.includes(token)) score += 6;
      else if (lowerPath.includes(token)) score += 2;
    }
    for (const group of activeGroups) {
      if (group.some(term => lowerName.includes(term))) score += 4;
      else if (group.some(term => lowerPath.includes(term))) score += 1;
    }
    scored.push({ documentName: name, documentPath: path, score });
  }
  const matched = scored.filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.documentName.length - b.documentName.length || a.documentName.localeCompare(b.documentName));
  const selected = matched.length ? matched : scored;
  return selected.slice(0, limit).map(({ documentName: name, documentPath }) => ({ documentName: name, documentPath }));
}

async function fetchLeftTreeLeaves({ serviceCode }) {
  const rest = window.cb?.rest;
  if (typeof rest?.ajax !== 'function') return [];
  const tree = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 6000);
    try {
      rest.ajax('/tpl/mgmt/getLeftTree?serviceCode=' + serviceCode, { method: 'POST', domainKey: 'ucf-mdf', diworkCode: serviceCode, params: { orgId: '666666' },
        callback(error, data) {
          clearTimeout(timer);
          resolve(error ? null : data);
        } });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
  if (!Array.isArray(tree)) return [];
  const leaves = [];
  const visit = (nodes, parents) => {
    for (const node of nodes) {
      const path = [...parents, node.name];
      if (node.children?.length) visit(node.children, path);
      else if (node.name) leaves.push({ documentName: node.name, documentPath: path });
    }
  };
  visit(tree, []);
  return leaves;
}

const listUrl = '/template/manage/listTenantTemplates';
const listPath = '/iuap-metadata-ui' + listUrl;

async function queryNativeTemplates(input) {
  const { serviceCode, listUrl, listPath, documentName, documentPath, pageType, templateId, templateName,
    transactionType, limit } = input;
  const rest = window.cb?.rest;
  if (typeof rest?.ajax !== 'function') return { fallbackReason: 'native_query_unavailable' };

  // This is the same browser-side request builder that adds the workbench's session context.
  const post = (path, params) => new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 8000);
    try {
      rest.ajax(path + '?serviceCode=' + serviceCode, { method: 'POST', domainKey: 'ucf-mdf', diworkCode: serviceCode, params,
        callback(error, data) {
          clearTimeout(timer);
          resolve(error ? null : data);
        } });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
  const orgId = '666666';
  const terminalType = '1';
  const tree = await post('/tpl/mgmt/getLeftTree', { orgId });
  if (!Array.isArray(tree)) return { fallbackReason: 'document_tree_request_failed' };
  const exactMatches = [];
  const ciMatches = [];
  const allLeaves = [];
  const lowerQuery = String(documentName || '').toLowerCase();
  const pathMatches = (path, ci) => !documentPath ||
    (documentPath.length === path.length && documentPath.every((name, index) =>
      ci ? String(name).toLowerCase() === String(path[index]).toLowerCase() : name === path[index]));
  const visit = (nodes, parents) => {
    for (const node of nodes) {
      const path = [...parents, node.name];
      if (node.children?.length) visit(node.children, path);
      else {
        if (node.name) allLeaves.push({ documentName: node.name, documentPath: path });
        if (node.name === documentName && pathMatches(path, false)) {
          exactMatches.push({ node, documentPath: path });
        } else if (String(node.name || '').toLowerCase() === lowerQuery && pathMatches(path, true)) {
          ciMatches.push({ node, documentPath: path });
        }
      }
    }
  };
  visit(tree, []);
  const matches = exactMatches.length ? exactMatches : ciMatches;
  if (matches.length !== 1) return { status: matches.length ? 'ambiguous_document' : 'document_not_found', documentName,
    candidates: matches.map(match => ({ documentName: match.node.name, documentPath: match.documentPath })),
    ...(matches.length === 0 ? { allLeaves } : {}) };
  const [{ node, documentPath: actualPath }] = matches;
  const resolvedDocumentName = node.name;
  const { appCode, serviceCode: wbServiceCode } = node;
  if (!appCode || !wbServiceCode) return { fallbackReason: 'document_context_unavailable' };
  const group = await post('/tpl/mgmt/getTplGroupType', { appCode, wbServiceCode });
  const terminal = group?.terminalTypes?.find(item => item.terminalType === terminalType);
  if (!Array.isArray(terminal?.bills)) return { fallbackReason: 'page_type_request_failed' };
  const pages = terminal.bills.filter(bill => bill.billType === 'Voucher' && bill.billName &&
    !/[(（](?:移动端|Mobile)[)）]$/i.test(bill.billName));
  const requested = pageType ?? resolvedDocumentName;
  const types = pages.filter(bill => bill.billName === requested);
  const bill = types.length === 1 ? types[0] : !pageType && pages.length === 1 ? pages[0] : null;
  if (!bill || !bill.billNo || !bill.ownDomain || !bill.domainKey || !bill.billUiType || !bill.regType ||
      bill.appCode !== appCode || bill.wbServiceCode !== wbServiceCode) {
    return { fallbackReason: 'page_type_context_unavailable' };
  }

  const start = performance.now();
  const data = await post(listUrl, { ownDomain: bill.ownDomain, domain: bill.domainKey, appCode,
    serviceCode: wbServiceCode, wbServiceCode, orgId, terminalType, billNo: bill.billNo,
    billUiType: bill.billUiType, regType: bill.regType });
  if (!Array.isArray(data)) return { fallbackReason: 'template_list_request_failed' };
  const request = { method: 'POST', path: listPath, businessStatus: 200 };
  const timing = performance.getEntriesByType('resource').findLast(entry =>
    entry.startTime >= start && new URL(entry.name, location.href).pathname === listPath);
  if (timing?.responseStatus) request.httpStatus = timing.responseStatus;

  const rows = [];
  for (const item of data) {
    const row = { templateId: item.tplId, templateName: item.tplName, transactionType: item.transTypeName ?? '' };
    if (!/^\d+$/.test(row.templateId) || (templateId && row.templateId !== templateId) ||
        (templateName && row.templateName !== templateName)) continue;
    if (/^\d+$/.test(transactionType ?? '')) {
      const assigned = item.assignTransTypeIdList;
      if (item.transTypeId !== transactionType && !(Array.isArray(assigned) && assigned.includes(transactionType))) continue;
    } else if (transactionType && row.transactionType !== transactionType) continue;
    rows.push(row);
  }
  return { status: 'queried', documentName: resolvedDocumentName, documentPath: actualPath, pageType: bill.billName, billNo: bill.billNo,
    rows: rows.slice(0, limit), matchCount: rows.length, scannedRows: data.length, truncated: rows.length > limit, request };
}

function readTemplateTable({ templateId, templateName, transactionType, limit }) {
  const list = document.querySelector('#GZTTMP011');
  const renderedRows = new Map();
  for (const row of list.querySelectorAll('[role=row]')) {
    const cell = key => row.querySelector('.columnkey-' + key)?.textContent.trim();
    const id = cell('tplId');
    if (!/^\d+$/.test(id)) continue;
    renderedRows.set(id, { templateId: id, templateName: cell('tplName'), transactionType: cell('transTypeName') ?? '' });
  }
  const rows = [...renderedRows.values()].filter(row => (!templateId || row.templateId === templateId) &&
    (!templateName || row.templateName === templateName) && (!transactionType || row.transactionType === transactionType));
  const rowCount = list.querySelector('[role=grid]')?.getAttribute('aria-rowcount');
  const complete = rowCount != null && Number(rowCount) === renderedRows.size + 1 ||
    !renderedRows.size && !!list.querySelector('.noDataHelper .wui-empty');
  return { rows: rows.slice(0, limit), matchCount: complete ? rows.length : null, scannedRows: renderedRows.size,
    truncated: !complete || rows.length > limit };
}

export async function queryTemplates(task, page, input) {
  const documentName = input.documentName ?? input.documentPath?.at(-1) ?? defaultDocument;
  const args = { ...input, documentName, limit: input.limit ?? 10 };
  const opened = await openNode(task, page, { nodeName: templateNode.nodeName });
  if (opened.status !== 'opened') return opened;
  const native = await page.evaluate(queryNativeTemplates, { ...args, serviceCode: templateNode.nodeCode, listUrl, listPath });
  if (!native.fallbackReason) {
    if (native.status === 'document_not_found' && Array.isArray(native.allLeaves)) {
      const { allLeaves, ...rest } = native;
      return { ...rest, candidates: rankDocumentCandidates(allLeaves, args), totalLeaves: allLeaves.length, transport: 'api' };
    }
    return { ...native, transport: 'api' };
  }
  // The rendered grid exposes transaction type names only. A name is not evidence of an ID.
  if (/^\d+$/.test(input.transactionType ?? '')) return { status: 'transaction_type_id_unverified', fallbackReason: native.fallbackReason };
  const document = await openTemplateList(task, page, args, true);
  const path = { transport: 'ui', fallbackReason: native.fallbackReason };
  if (document.status) return { ...document, ...path };
  const result = await page.evaluate(readTemplateTable, args);
  return { ...document, ...result, ...path, status: 'queried' };
}
