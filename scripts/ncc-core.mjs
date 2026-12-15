// YonBIP 高级版 / NC Cloud fast-path browser runtime helpers.
// Runs inside ego-browser nodejs (or unit tests with a mock Page).

export const WORKBENCH_PATH = '/nccloud/resources/workbench/public/common/main/index.html';

export const OPENING_NODES = {
  gl: { appcode: '20020401', pagecode: '20020401PAGE', modulePath: '/nccloud/resources/gl/openBalance/' },
  fa: { appcode: '201201504A', pagecode: '201201504A_list_1', modulePath: '/nccloud/resources/fa/' },
  ap: { appcode: '20080PBM402', pagecode: '20080PBM_LIST', modulePath: '/nccloud/resources/arap/payablebill/' },
  ar: { appcode: '20060RBM402', pagecode: '20060RBM_LIST', modulePath: '/nccloud/resources/arap/receivablebill/' },
  pay: { appcode: '20080EBM404', pagecode: '20080EBM_LIST', modulePath: '/nccloud/resources/arap/paybill/' }
};

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

export function normalizeRelPath(pageurl) {
  const raw = requiredText(pageurl, 'pageurl');
  if (raw.startsWith('../')) return raw;
  const prefix = '/nccloud/resources/';
  if (raw.startsWith(prefix)) return '../../../../' + raw.slice(prefix.length);
  return '../../../../' + raw.replace(/^\/+/, '');
}

export function amountInCents(value, name = 'amount') {
  const raw = value && typeof value === 'object' ? (value.value ?? value.display) : value;
  if (raw === '' || raw === null || raw === undefined) return 0n;
  if (typeof raw !== 'number' && typeof raw !== 'string') throw new Error(`Missing ${name}`);
  const text = String(raw).trim();
  if (!text) return 0n;
  const normalized = text.replace(/,/g, '');
  const match = normalized.match(/^([+-]?)(\d+)(?:\.(\d+))?$/);
  if (!match) throw new Error(`Invalid ${name}: ${text}`);
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) {
    throw new Error(`Unsupported ${name} precision: ${text}`);
  }
  const cents = BigInt(whole) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, '0'));
  return sign === '-' ? -cents : cents;
}

export function amountFromCents(cents) {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return Number(`${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`);
}

export function parseTotalText(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  const match = trimmed.match(/(?:查询成功[，,]\s*)?共\s*([\d,]+)\s*条/i) ||
    trimmed.match(/\bTotal\s*[:：]?\s*([\d,]+)/i) ||
    trimmed.match(/^([\d,]+)$/);
  if (!match) return null;
  const n = Number(match[1].replace(/,/g, ''));
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function pickPaths(value, paths) {
  if (!Array.isArray(paths) || !paths.length) return value;
  const out = {};
  for (const rawPath of paths) {
    const parts = String(rawPath).split('.').filter(Boolean);
    let cur = value;
    for (const part of parts) {
      if (cur == null || typeof cur !== 'object') { cur = undefined; break; }
      cur = cur[part];
    }
    out[rawPath] = cur;
  }
  return out;
}

export function clipPayload(value, maxChars = 12000) {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return { data: null, rawLength: 0, truncated: false };
  if (serialized.length <= maxChars) return { data: value, rawLength: serialized.length, truncated: false };
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).slice(0, 30) : undefined;
  return {
    data: {
      truncated: true,
      ...(keys ? { keys } : {}),
      preview: serialized.slice(0, maxChars)
    },
    rawLength: serialized.length,
    truncated: true
  };
}

async function waitFor(check, timeoutMs, message) {
  const until = Date.now() + timeoutMs;
  do {
    const result = await check();
    if (result) return result;
    const remaining = until - Date.now();
    if (remaining <= 0) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(200, remaining)));
  } while (Date.now() < until);
  throw new Error(message);
}

async function ensureNcCloudUrl(page, fallbackUrl, timeoutMs = 15000) {
  let current = null;
  try { current = new URL(await page.url()); } catch { /* about:blank or malformed */ }
  const isNcCloud = u => Boolean(u && /^https?:$/.test(u.protocol) && /^\/nccloud(?:\/|$)/.test(u.pathname));
  if (isNcCloud(current)) return current;
  let target = null;
  try { target = fallbackUrl ? new URL(fallbackUrl) : null; } catch { /* ignore */ }
  if (isNcCloud(target) && typeof page.goto === 'function') {
    await page.goto(target.href, { waitUntil: 'commit', timeout: timeoutMs });
    const after = new URL(await page.url());
    if (isNcCloud(after)) return after;
  }
  throw new Error(`Open a YonBIP 高级版 NC Cloud page first (current: ${current?.href || 'unknown'})`);
}

async function ensureWorkbenchReady(page, fallbackUrl, timeoutMs = 15000) {
  const current = await ensureNcCloudUrl(page, fallbackUrl, timeoutMs);
  const shell = new URL(WORKBENCH_PATH, current.origin);
  if (current.pathname !== WORKBENCH_PATH) {
    shell.hash = '#/';
    await page.goto(shell.href, { waitUntil: 'commit', timeout: timeoutMs });
  }
  await waitFor(() => page.evaluate(() => {
    const nf = window['nc-lightapp-front'];
    return typeof nf?.ajax === 'function';
  }), timeoutMs, 'NC Cloud workbench nc-lightapp-front.ajax is not ready; verify login state');
  return shell;
}

async function evalAjax(page, { url, data = {}, method = 'POST', target = 'auto', sysAppcode, timeoutMs = 15000 }) {
  return page.evaluate(({ url, data, method, target, sysAppcode, timeoutMs }) => {
    const frameWin = document.querySelector('#mainiframe')?.contentWindow;
    const topApi = window['nc-lightapp-front'];
    const frameApi = frameWin?.['nc-lightapp-front'];
    let api = null;
    let targetUsed = null;
    if (target === 'frame') {
      api = frameApi;
      targetUsed = 'frame';
    } else if (target === 'top') {
      api = topApi;
      targetUsed = 'top';
    } else if (typeof frameApi?.ajax === 'function') {
      api = frameApi;
      targetUsed = 'frame';
    } else if (typeof topApi?.ajax === 'function') {
      api = topApi;
      targetUsed = 'top';
    }
    if (typeof api?.ajax !== 'function') {
      return { ok: false, targetUsed, error: `nc-lightapp-front.ajax is unavailable in target=${target}` };
    }
    const formatError = err => {
      if (err == null) return 'Unknown NC Cloud ajax error';
      if (typeof err === 'string') return err.slice(0, 600);
      const msg = err.message || err.data?.message || err.responseJSON?.message || err.statusText;
      if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 600);
      try { return JSON.stringify(err).slice(0, 600); } catch { return String(err).slice(0, 600); }
    };
    return new Promise(resolve => {
      let settled = false;
      const done = payload => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(payload);
      };
      const timer = setTimeout(() => done({ ok: false, targetUsed, error: `NC Cloud ajax timeout after ${timeoutMs}ms` }), timeoutMs);
      try {
        const req = {
          url,
          type: method,
          data,
          ...(sysAppcode ? { sysAppcode } : {}),
          success: raw => {
            let parsed = raw;
            if (typeof raw === 'string') {
              try { parsed = JSON.parse(raw); } catch { /* keep string */ }
            }
            const failed = parsed && typeof parsed === 'object' && parsed.success === false;
            done({
              ok: !failed,
              targetUsed,
              success: failed ? false : parsed?.success ?? true,
              response: parsed,
              ...(failed ? { error: formatError(parsed.error || parsed.message || parsed) } : {})
            });
          },
          error: err => done({ ok: false, targetUsed, success: false, error: formatError(err) })
        };
        api.ajax(req);
      } catch (err) {
        done({ ok: false, targetUsed, success: false, error: formatError(err) });
      }
    });
  }, { url, data, method, target, sysAppcode, timeoutMs });
}

export function flattenMenuItems(node, out = [], seen = new Set(), depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return out;
  if (Array.isArray(node)) {
    for (const item of node) flattenMenuItems(item, out, seen, depth + 1);
    return out;
  }
  const appcode = typeof node.appcode === 'string' && node.appcode.trim()
    ? node.appcode.trim()
    : (typeof node.funcode === 'string' && node.funcode.trim() ? node.funcode.trim() : '');
  const name = String(node.name || node.menuname || node.title || '').trim();
  const pagecode = String(node.pagecode || '').trim();
  if (appcode && name) {
    const key = `${appcode}|${pagecode}|${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({
        appcode,
        ...(pagecode ? { pagecode } : {}),
        name,
        ...(node.code ? { code: String(node.code) } : {}),
        ...(node.appid ? { appid: String(node.appid) } : {}),
        ...(node.module ? { module: String(node.module) } : {})
      });
    }
  }
  for (const child of Object.values(node)) {
    if (child && typeof child === 'object') flattenMenuItems(child, out, seen, depth + 1);
  }
  return out;
}

export async function searchNode(page, input = {}) {
  const keyword = requiredText(input.keyword, 'keyword');
  const limit = Number.isInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 50) : 20;
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 15000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);
  const res = await evalAjax(page, {
    url: '/nccloud/platform/appregister/searchmenuitem.do',
    method: 'POST',
    target: input.target || 'auto',
    sysAppcode: '10228888',
    data: { search_content: keyword, apptype: '1' },
    timeoutMs
  });
  if (!res.ok) return { ok: false, keyword, error: res.error || 'searchmenuitem.do failed' };
  const all = flattenMenuItems(res.response?.data ?? res.response);
  return {
    ok: true,
    keyword,
    count: Math.min(all.length, limit),
    totalMatches: all.length,
    truncated: all.length > limit,
    items: all.slice(0, limit)
  };
}

export async function openNode(page, input = {}) {
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 20000;
  const requireAjax = input.requireAjax !== false;
  let appcode = typeof input.appcode === 'string' && input.appcode.trim() ? input.appcode.trim() : '';
  let pagecode = typeof input.pagecode === 'string' && input.pagecode.trim() ? input.pagecode.trim() : '';
  const keyword = typeof input.keyword === 'string' && input.keyword.trim() ? input.keyword.trim() : '';
  if (!appcode && !keyword) throw new Error('appcode or keyword is required');

  await ensureWorkbenchReady(page, input.runUrl, timeoutMs);

  if (!appcode) {
    const found = await searchNode(page, { keyword, limit: 20, target: 'top', timeoutMs });
    if (!found.ok) return { ok: false, reason: 'search_failed', keyword, error: found.error };
    const exact = found.items.filter(item => item.name === keyword);
    const chosen = exact.length === 1 ? exact[0] : (found.items.length === 1 ? found.items[0] : null);
    if (!chosen) {
      return {
        ok: false,
        reason: found.items.length ? 'ambiguous_node' : 'node_not_found',
        keyword,
        candidates: found.items.slice(0, 10)
      };
    }
    appcode = chosen.appcode;
    if (!pagecode && chosen.pagecode) pagecode = chosen.pagecode;
  }

  const openRes = await evalAjax(page, {
    url: '/nccloud/platform/appregister/openapp2.do',
    method: 'POST',
    target: 'top',
    data: pagecode ? { appcode, pagecode } : { appcode },
    timeoutMs
  });
  if (!openRes.ok) {
    return { ok: false, reason: 'openapp_failed', appcode, pagecode, error: openRes.error };
  }
  const meta = openRes.response?.data?.data ?? openRes.response?.data ?? openRes.response;
  if (!meta || typeof meta !== 'object') {
    return { ok: false, reason: 'openapp_empty', appcode, pagecode };
  }
  if (meta.is_haspower === false) {
    return { ok: false, reason: 'no_permission', appcode, pagecode, menu: meta.menu || '' };
  }
  const resolvedPagecode = pagecode || String(meta.pagecode || '').trim();
  const rawPageUrl = input.relPath || meta.pageurl;
  if (!rawPageUrl || !resolvedPagecode) {
    return { ok: false, reason: 'openapp_incomplete', appcode, pagecode: resolvedPagecode, pageurl: rawPageUrl || '' };
  }

  const relPath = normalizeRelPath(rawPageUrl);
  const nodeKey = `${appcode}-${resolvedPagecode}`;
  const hash = `#/ifr?page=${nodeKey}`;
  const expectedPathPart = relPath.replace(/^(?:\.\.\/)+/, '').split('#')[0].split('?')[0];

  await page.evaluate(({ nodeKey, relPath, appcode, pagecode, meta, hash }) => {
    const enc2 = s => encodeURIComponent(encodeURIComponent(String(s || '')));
    const value =
      'ifr=' + enc2(relPath) +
      '&c=' + encodeURIComponent(appcode) +
      '&p=' + encodeURIComponent(pagecode) +
      '&ar=' + encodeURIComponent(meta.appid || '') +
      '&lang=simpchn' +
      '&b1=' + enc2(meta.field || '') +
      '&b2=' + enc2(meta.module || '') +
      '&b3=' + enc2(meta.menuclass || '') +
      '&n=' + enc2(meta.menu || '');
    let map = {};
    try { map = JSON.parse(sessionStorage.getItem('NCCAPPURL') || '{}'); } catch { /* reset malformed */ }
    map[nodeKey] = value;
    sessionStorage.setItem('NCCAPPURL', JSON.stringify(map));
    if (location.hash !== hash) location.hash = hash;
  }, { nodeKey, relPath, appcode, pagecode: resolvedPagecode, meta, hash });

  const frameState = await waitFor(() => page.evaluate(({ hash, expectedPathPart, marker, requireAjax }) => {
    if (location.hash !== hash) return null;
    const frame = document.querySelector('#mainiframe');
    const doc = frame?.contentDocument;
    if (!doc?.body || doc.readyState === 'loading') return null;
    const frameUrl = frame.contentWindow?.location?.href || frame.src || '';
    if (expectedPathPart && !frameUrl.includes(expectedPathPart)) return null;
    if (marker && !doc.querySelector(marker)) return null;
    const hasAjax = typeof frame.contentWindow?.['nc-lightapp-front']?.ajax === 'function';
    if (requireAjax && !hasAjax) return null;
    return { frameUrl, hasAjax };
  }, { hash, expectedPathPart, marker: input.marker || null, requireAjax }),
    timeoutMs, `NC Cloud node ${nodeKey} did not become ready within ${timeoutMs}ms`);

  return {
    ok: true,
    nodeKey,
    appcode,
    pagecode: resolvedPagecode,
    menu: meta.menu || '',
    module: meta.module || '',
    appid: meta.appid || '',
    pageurl: meta.pageurl || relPath,
    hash,
    frameUrl: frameState.frameUrl,
    hasAjax: frameState.hasAjax
  };
}

export async function callAjax(page, input = {}) {
  const url = requiredText(input.url, 'url');
  if (!/^\/nccloud\/[\w./-]+\.do$/.test(url)) {
    throw new Error('url must be a same-origin /nccloud/.../*.do path');
  }
  const method = input.method === 'GET' ? 'GET' : 'POST';
  const target = ['auto', 'frame', 'top'].includes(input.target) ? input.target : 'auto';
  const maxChars = Number.isInteger(input.maxChars) && input.maxChars > 0 ? Math.min(input.maxChars, 32000) : 10000;
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 20000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  const res = await evalAjax(page, {
    url,
    data: input.data ?? {},
    method,
    target,
    sysAppcode: input.sysAppcode,
    timeoutMs
  });
  if (!res.ok) {
    return {
      ok: false,
      url,
      method,
      targetUsed: res.targetUsed,
      success: res.success ?? false,
      error: res.error || 'NC Cloud ajax failed'
    };
  }
  const projected = pickPaths(res.response, input.pick);
  const clipped = clipPayload(projected, maxChars);
  return {
    ok: true,
    url,
    method,
    targetUsed: res.targetUsed,
    success: res.success,
    ...clipped
  };
}

export async function inspectPage(page, input = {}) {
  const maxRows = Number.isInteger(input.maxRows) && input.maxRows > 0 ? Math.min(input.maxRows, 50) : 10;
  const maxButtons = Number.isInteger(input.maxButtons) && input.maxButtons > 0 ? Math.min(input.maxButtons, 80) : 30;
  const frameSelector = typeof input.frameSelector === 'string' && input.frameSelector.trim()
    ? input.frameSelector.trim() : '#mainiframe';
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 15000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  return page.evaluate(({ maxRows, maxButtons, frameSelector }) => {
    const visible = el => Boolean(el && el.getClientRects && el.getClientRects().length > 0);
    const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim();
    const parseTotal = text => {
      const m = String(text || '').match(/(?:查询成功[，,]\s*)?共\s*([\d,]+)\s*条/i) ||
        String(text || '').match(/\bTotal\s*[:：]?\s*([\d,]+)/i);
      return m ? Number(m[1].replace(/,/g, '')) : null;
    };

    const topUrl = location.href;
    const hash = location.hash || '';
    const nodeMatch = hash.match(/[?&#]page=([^&#]+)/i);
    const nodeKey = nodeMatch ? decodeURIComponent(nodeMatch[1]) : '';
    const hasTopAjax = typeof window['nc-lightapp-front']?.ajax === 'function';

    const mainFrame = document.querySelector(frameSelector);
    let doc = document;
    let win = window;
    let frameUrl = '';
    let framePath = '';
    if (mainFrame?.contentDocument?.body) {
      doc = mainFrame.contentDocument;
      win = mainFrame.contentWindow;
      frameUrl = win?.location?.href || mainFrame.src || '';
      framePath = win?.location?.pathname || '';
    }
    const hasFrameAjax = win !== window && typeof win?.['nc-lightapp-front']?.ajax === 'function';

    // Collect visible headings/title
    const titleEl = doc.querySelector('.bill-info-title, .title-search-detail h2, .nc-bill-header-area .header-title-search-area, h1, h2');
    const title = clean(titleEl?.innerText || doc.title || '');

    // Visible toolbar/action buttons
    const seenButtons = new Set();
    const buttons = [];
    for (const btn of doc.querySelectorAll('button, .wui-button, .u-button, .nc-button-wrapper')) {
      if (!visible(btn)) continue;
      const text = clean(btn.innerText);
      if (!text || text.length > 40 || seenButtons.has(text)) continue;
      seenButtons.add(text);
      const disabled = Boolean(btn.disabled || btn.matches('[aria-disabled="true"], .disabled, .u-button-disabled'));
      buttons.push({ text, disabled });
      if (buttons.length >= maxButtons) break;
    }

    // Visible search/filter fields
    const searchFields = [];
    const searchRoot = doc.querySelector('.nc-bill-search-area, .search-area, .NCC-search-area') || doc;
    for (const item of searchRoot.querySelectorAll('.search-area-contant .refer-wrapper, .u-form-item, .form-item, .search-item')) {
      if (!visible(item)) continue;
      const label = clean(item.querySelector('label, .form-item-label, .item-label, .refer-placeholder')?.innerText);
      const inputEl = item.querySelector('input, textarea, select');
      const val = clean(inputEl?.value ?? item.querySelector('.refer-input, .u-select-selection-selected-value')?.innerText);
      if (label || val) searchFields.push({ label: label.slice(0, 40), value: val.slice(0, 80) });
      if (searchFields.length >= 25) break;
    }

    // Parse visible tables / grids + pagination totals
    const bodyText = clean(doc.body?.innerText || '');
    const pageTotal = parseTotal(bodyText);
    const tables = [];
    for (const table of doc.querySelectorAll('table')) {
      if (!visible(table)) continue;
      const headers = [...table.querySelectorAll('thead th, tr:first-child th')].map(th => clean(th.innerText)).filter(Boolean);
      const bodyRows = [...table.querySelectorAll('tbody tr')].filter(visible);
      const footerRows = [...table.querySelectorAll('tfoot tr')].filter(visible);
      if (!headers.length && !bodyRows.length) continue;
      const toCells = tr => [...tr.querySelectorAll('td, th')].map(td => clean(td.innerText));
      const sampleRows = bodyRows.slice(0, maxRows).map(tr => {
        const cells = toCells(tr);
        if (headers.length && cells.length === headers.length) {
          return Object.fromEntries(headers.map((h, i) => [h, cells[i]]));
        }
        return cells;
      });
      const footerSummary = footerRows.length ? toCells(footerRows[0]) : null;
      tables.push({
        headers: headers.slice(0, 30),
        visibleRows: bodyRows.length,
        ...(footerSummary ? { footerSummary: footerSummary.slice(0, 30) } : {}),
        sampleRows
      });
      if (tables.length >= 5) break;
    }

    // Visible dialogs/modals (check both iframe and top shell)
    const modals = [];
    for (const scopeDoc of (doc === document ? [document] : [doc, document])) {
      for (const modal of scopeDoc.querySelectorAll('.nc-modal, .u-modal, .ant-modal, [role="dialog"]')) {
        if (!visible(modal)) continue;
        const mTitle = clean(modal.querySelector('.u-modal-title, .ant-modal-title, .modal-title, h4, h3')?.innerText);
        const mBtns = [...modal.querySelectorAll('button')].filter(visible).map(b => clean(b.innerText)).filter(Boolean);
        modals.push({
          title: mTitle.slice(0, 80),
          text: clean(modal.innerText).slice(0, 400),
          buttons: [...new Set(mBtns)].slice(0, 10)
        });
        if (modals.length >= 5) break;
      }
    }

    // Visible toast / banner messages
    const toasts = [];
    for (const scopeDoc of (doc === document ? [document] : [doc, document])) {
      for (const el of scopeDoc.querySelectorAll('.toast, .nc-message, .u-message, .ant-message-notice, .ant-notification-notice')) {
        if (!visible(el)) continue;
        const txt = clean(el.innerText);
        if (txt) toasts.push(txt.slice(0, 200));
        if (toasts.length >= 5) break;
      }
    }

    return {
      ok: true,
      topUrl,
      hash,
      nodeKey,
      frameUrl,
      framePath,
      iframeCount: document.querySelectorAll('iframe').length,
      hasTopAjax,
      hasFrameAjax,
      title,
      total: pageTotal,
      emptyState: /暂无数据|No\s+data/i.test(bodyText),
      buttons,
      searchFields,
      tables,
      modals,
      toasts
    };
  }, { maxRows, maxButtons, frameSelector });
}

export async function glOpeningTotals(page, input = {}) {
  const bookId = requiredText(input.bookId, 'bookId');
  const currencyId = requiredText(input.currencyId, 'currencyId');
  const year = String(input.year ?? '');
  const period = String(input.period ?? '');
  if (!/^\d{4}$/.test(year) || !/^(?:0?[1-9]|1[0-2])$/.test(period)) {
    throw new Error('Invalid year or period');
  }
  const expected = amountInCents(input.expectedDifference ?? 0, 'expectedDifference');
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 20000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  if (input.autoOpen !== false) {
    const opened = await openNode(page, {
      appcode: OPENING_NODES.gl.appcode,
      pagecode: OPENING_NODES.gl.pagecode,
      requireAjax: true,
      runUrl: input.runUrl,
      timeoutMs
    });
    if (!opened.ok) return { ok: false, stage: 'open_node', ...opened };
  }

  const query = {
    pk_accountingbook: bookId,
    year,
    period: String(Number(period)).padStart(2, '0'),
    pk_currtype: currencyId,
    isIncludeStop: Boolean(input.includeStopped)
  };
  const res = await evalAjax(page, {
    url: '/nccloud/gl/voucher/getInit.do',
    method: 'POST',
    target: 'auto',
    data: query,
    timeoutMs
  });
  if (!res.ok) return { ok: false, stage: 'ajax', error: res.error };
  const rows = res.response?.data?.initvos;
  if (!Array.isArray(rows) || rows.some(row => !['Y', 'N'].includes(row?.endflag?.value))) {
    throw new Error('缺少可识别的总账期初科目行');
  }
  const leaves = rows.filter(row => row.endflag.value === 'Y');
  if (!leaves.length) throw new Error('查询没有返回末级科目');
  let debit = 0n;
  let credit = 0n;
  for (const row of leaves) {
    debit += amountInCents(row.localdebitamount, '账簿本币借方累计');
    credit += amountInCents(row.localcreditamount, '账簿本币贷方累计');
  }
  const diff = debit - credit;
  return {
    ok: diff === expected,
    bookId,
    year,
    period: query.period,
    currencyId,
    leaves: leaves.length,
    debit: amountFromCents(debit),
    credit: amountFromCents(credit),
    amountDiff: amountFromCents(diff)
  };
}

export async function faCardsSummary(page, input = {}) {
  const pkOrg = requiredText(input.pkOrg, 'pkOrg');
  const pagecode = typeof input.pagecode === 'string' && input.pagecode.trim()
    ? input.pagecode.trim() : OPENING_NODES.fa.pagecode;
  const pageSize = Number.isInteger(input.pageSize) && input.pageSize > 0 ? Math.min(input.pageSize, 1000) : 500;
  const maxPages = Number.isInteger(input.maxPages) && input.maxPages > 0 ? Math.min(input.maxPages, 20) : 10;
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 20000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  if (input.autoOpen === true) {
    const opened = await openNode(page, {
      appcode: input.appcode || OPENING_NODES.fa.appcode,
      pagecode,
      requireAjax: true,
      runUrl: input.runUrl,
      timeoutMs
    });
    if (!opened.ok) return { ok: false, stage: 'open_node', ...opened };
  }

  const conditions = [
    { field: 'pk_org', value: { firstvalue: pkOrg, secondvalue: '' }, oprtype: '=' }
  ];
  if (typeof input.pkAccbook === 'string' && input.pkAccbook.trim()) {
    conditions.push({ field: 'pk_accbook', value: { firstvalue: input.pkAccbook.trim(), secondvalue: '' }, oprtype: '=' });
  }

  const allRows = [];
  let total = null;
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    // Do NOT send billtype; H1 returns an empty success payload when billtype is included.
    const data = {
      queryAreaCode: 'searchArea',
      ...(input.oid ? { oid: input.oid } : {}),
      querytype: 'tree',
      querycondition: { logic: 'and', conditions },
      pageInfo: { pageIndex, pageSize },
      pagecode,
      ...(input.templateId ? { userdefObj: { templateid: input.templateId } } : {})
    };
    const res = await evalAjax(page, {
      url: '/nccloud/fa/facard/querylist.do',
      method: 'POST',
      target: 'auto',
      data,
      timeoutMs
    });
    if (!res.ok) return { ok: false, stage: 'ajax', pageIndex, error: res.error };
    const body = res.response?.data;
    const rows = body?.list_head?.rows || body?.pageVO?.pageData || body?.pageVO?.rows || body?.rows || [];
    if (!Array.isArray(rows)) throw new Error('Malformed FA querylist.do response');
    const reportedTotal = body?.list_head?.pageinfo?.total ?? body?.pageVO?.recordCount ?? body?.total;
    if (reportedTotal !== undefined && reportedTotal !== null) {
      const parsed = Number(reportedTotal);
      if (Number.isSafeInteger(parsed) && parsed >= 0) total = parsed;
    }
    allRows.push(...rows);
    if (rows.length < pageSize || (total !== null && allRows.length >= total)) break;
  }

  const getField = (row, ...names) => {
    const bag = row?.values || row || {};
    for (const name of names) {
      const v = bag[name];
      if (v !== undefined && v !== null) return v;
    }
    return undefined;
  };

  let originCents = 0n;
  let accuDepCents = 0n;
  let netCents = 0n;
  const seen = new Set();
  const duplicateCodes = [];
  const sampleRows = [];
  for (const row of allRows) {
    const codeObj = getField(row, 'asset_code', 'card_code', 'bill_code', 'pk_card');
    const code = String(codeObj?.value ?? codeObj?.display ?? codeObj ?? '').trim();
    if (code) {
      if (seen.has(code)) duplicateCodes.push(code);
      else seen.add(code);
    }
    const orig = amountInCents(getField(row, 'originvalue', 'localoriginvalue'), 'originvalue');
    const acc = amountInCents(getField(row, 'accudep', 'localaccudep'), 'accudep');
    const net = amountInCents(getField(row, 'netvalue', 'localnetvalue'), 'netvalue');
    originCents += orig;
    accuDepCents += acc;
    netCents += net;
    if (sampleRows.length < 10) {
      const nameObj = getField(row, 'asset_name', 'name');
      sampleRows.push({
        code,
        name: String(nameObj?.value ?? nameObj?.display ?? nameObj ?? '').trim(),
        originValue: amountFromCents(orig),
        accuDep: amountFromCents(acc),
        netValue: amountFromCents(net)
      });
    }
  }

  const resolvedTotal = total ?? allRows.length;
  const complete = allRows.length === resolvedTotal;
  let ok = complete && duplicateCodes.length === 0;
  if (input.expectedCount !== undefined) ok = ok && resolvedTotal === input.expectedCount;
  if (input.expectedOriginSum !== undefined) {
    ok = ok && originCents === amountInCents(input.expectedOriginSum, 'expectedOriginSum');
  }

  return {
    ok,
    pkOrg,
    pagecode,
    total: resolvedTotal,
    fetchedRows: allRows.length,
    complete,
    uniqueCodes: seen.size,
    duplicateCodes: duplicateCodes.slice(0, 10),
    originValueSum: amountFromCents(originCents),
    accuDepSum: amountFromCents(accuDepCents),
    netValueSum: amountFromCents(netCents),
    sampleRows
  };
}

export async function arapOpeningSummary(page, input = {}) {
  const side = input.side;
  if (!['ap', 'ar', 'pay'].includes(side)) throw new Error('side must be ap, ar, or pay');
  const spec = OPENING_NODES[side];
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 20000;
  const maxSampleRows = Number.isInteger(input.maxSampleRows) && input.maxSampleRows > 0
    ? Math.min(input.maxSampleRows, 30) : 10;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  const currentModuleOk = await page.evaluate(modulePath => {
    const frame = document.querySelector('#mainiframe');
    const path = frame?.contentWindow?.location?.pathname || '';
    return path.startsWith(modulePath);
  }, spec.modulePath);

  if (!currentModuleOk) {
    if (input.autoOpen === false) {
      return { ok: false, side, reason: 'wrong_module', expectedModule: spec.modulePath };
    }
    const opened = await openNode(page, {
      appcode: input.appcode || spec.appcode,
      pagecode: input.pagecode || spec.pagecode,
      requireAjax: true,
      runUrl: input.runUrl,
      timeoutMs
    });
    if (!opened.ok) return { ok: false, side, stage: 'open_node', ...opened };
  }

  const snapshot = await page.evaluate(({ modulePath, maxSampleRows }) => {
    const visible = el => Boolean(el && el.getClientRects && el.getClientRects().length > 0);
    const clean = t => String(t ?? '').replace(/\s+/g, ' ').trim();
    const frame = document.querySelector('#mainiframe');
    const doc = frame?.contentDocument;
    if (!doc?.body || doc.readyState === 'loading') return { notReady: true };
    const actualPath = frame.contentWindow?.location?.pathname || '';
    if (!actualPath.startsWith(modulePath)) return { wrongModule: true, actualPath };

    const bodyText = clean(doc.body.innerText || '');
    const totalMatch = bodyText.match(/(?:查询成功[，,]\s*)?共\s*([\d,]+)\s*条/i) ||
      bodyText.match(/\bTotal\s*[:：]?\s*([\d,]+)/i);
    const parsedTotal = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null;
    const emptyState = /暂无数据|No\s+data/i.test(bodyText);

    // Read search/org values
    const searchFields = [];
    const searchRoot = doc.querySelector('.nc-bill-search-area, .search-area, .NCC-search-area') || doc;
    for (const item of searchRoot.querySelectorAll('.search-area-contant .refer-wrapper, .u-form-item, .form-item, .search-item')) {
      if (!visible(item)) continue;
      const label = clean(item.querySelector('label, .form-item-label, .item-label')?.innerText);
      const val = clean(item.querySelector('input, textarea, select')?.value ?? item.querySelector('.refer-input')?.innerText);
      if (label || val) searchFields.push({ label, value: val });
      if (searchFields.length >= 20) break;
    }

    // Pick the primary visible data table (largest column/row table)
    const candidateTables = [...doc.querySelectorAll('table')].filter(visible);
    candidateTables.sort((a, b) =>
      (b.querySelectorAll('tbody tr').length + b.querySelectorAll('th').length) -
      (a.querySelectorAll('tbody tr').length + a.querySelectorAll('th').length));
    const table = candidateTables[0] || null;

    let headers = [];
    let rows = [];
    let footerRow = null;
    if (table) {
      headers = [...table.querySelectorAll('thead th, tr:first-child th')].map(th => clean(th.innerText));
      const allBodyRows = [...table.querySelectorAll('tbody tr')].filter(visible);
      for (const tr of allBodyRows) {
        const cells = [...tr.querySelectorAll('td')].map(td => clean(td.innerText));
        if (!cells.length) continue;
        if (cells.some(c => /^(?:合计|Total)$/i.test(c))) {
          footerRow = cells;
          continue;
        }
        rows.push(cells);
      }
      if (!footerRow) {
        const tfoot = [...table.querySelectorAll('tfoot tr')].filter(visible)[0] ||
          doc.querySelector('.u-table-footer tr, .table-footer tr');
        if (tfoot) footerRow = [...tfoot.querySelectorAll('td, th')].map(td => clean(td.innerText));
      }
    }

    // Auto-locate code, currency, and local amount columns by ZH/EN header patterns
    const findCol = pattern => headers.findIndex(h => pattern.test(h));
    const codeCol = findCol(/单据编号|单据号|Bill\s*No|Voucher\s*No|Code/i);
    const currCol = findCol(/币种|Currency/i);
    const localCol = findCol(/组织本币|本币金额|本币余额|本币|Local\s*Amount|Local\s*Balance/i);

    const parsedRows = rows.map(cells => ({
      code: codeCol >= 0 ? (cells[codeCol] || '') : (cells[1] || cells[0] || ''),
      currency: currCol >= 0 ? (cells[currCol] || '') : '',
      localAmount: localCol >= 0 ? (cells[localCol] || '') : '',
      cells
    }));

    return {
      actualPath,
      parsedTotal,
      emptyState,
      searchFields,
      headers,
      columns: { codeCol, currCol, localCol },
      visibleCount: parsedRows.length,
      parsedRows: parsedRows.map(({ code, currency, localAmount }) => ({ code, currency, localAmount })),
      sampleRows: parsedRows.slice(0, maxSampleRows).map(r =>
        headers.length && r.cells.length === headers.length
          ? Object.fromEntries(headers.map((h, i) => [h || `col_${i}`, r.cells[i]]))
          : r.cells),
      footerSummary: footerRow
        ? (headers.length && footerRow.length === headers.length
          ? Object.fromEntries(headers.map((h, i) => [h || `col_${i}`, footerRow[i]]).filter(([, v]) => v))
          : footerRow.filter(Boolean))
        : null
    };
  }, { modulePath: spec.modulePath, maxSampleRows });

  if (snapshot.notReady) return { ok: false, side, reason: 'page_not_ready' };
  if (snapshot.wrongModule) return { ok: false, side, reason: 'wrong_module', actualPath: snapshot.actualPath };

  if (input.expectedOrg) {
    const orgMatched = snapshot.searchFields.some(f =>
      f.value.includes(input.expectedOrg) || f.label.includes(input.expectedOrg));
    if (!orgMatched) {
      return { ok: false, side, reason: 'org_mismatch', expectedOrg: input.expectedOrg, searchFields: snapshot.searchFields };
    }
  }

  const total = snapshot.parsedTotal !== null
    ? snapshot.parsedTotal
    : (snapshot.emptyState && snapshot.visibleCount === 0 ? 0 : null);
  if (total === null) {
    return { ok: false, side, reason: 'missing_total', visibleRows: snapshot.visibleCount, headers: snapshot.headers };
  }

  const complete = snapshot.visibleCount === total;
  let localAmountSum = null;
  let currencies = [];
  if (complete && total === 0) {
    localAmountSum = 0;
  } else if (complete && snapshot.columns.localCol >= 0) {
    let sum = 0n;
    const currSet = new Set();
    const seenCodes = new Set();
    for (const row of snapshot.parsedRows) {
      if (row.code) {
        if (seenCodes.has(row.code)) {
          return { ok: false, side, reason: 'duplicate_code', code: row.code, total };
        }
        seenCodes.add(row.code);
      }
      if (row.currency) currSet.add(row.currency);
      sum += amountInCents(row.localAmount, 'localAmount');
    }
    localAmountSum = amountFromCents(sum);
    currencies = [...currSet].sort();
  }

  let ok = true;
  if (input.expectedCount !== undefined) ok = ok && total === input.expectedCount;
  if (input.expectedLocalSum !== undefined) {
    ok = ok && localAmountSum !== null &&
      amountInCents(localAmountSum, 'localAmountSum') === amountInCents(input.expectedLocalSum, 'expectedLocalSum');
  }

  return {
    ok,
    side,
    nodeKey: `${input.appcode || spec.appcode}-${input.pagecode || spec.pagecode}`,
    modulePath: snapshot.actualPath,
    total,
    visibleRows: snapshot.visibleCount,
    complete,
    ...(localAmountSum !== null ? { localAmountSum, currencies } : {}),
    ...(snapshot.footerSummary ? { footerSummary: snapshot.footerSummary } : {}),
    headers: snapshot.headers,
    sampleRows: snapshot.sampleRows
  };
}
