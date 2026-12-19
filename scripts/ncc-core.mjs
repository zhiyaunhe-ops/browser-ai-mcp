// YonBIP 高级版 / NC Cloud fast-path browser runtime helpers.
// Runs inside ego-browser nodejs (or unit tests with a mock Page).

export const WORKBENCH_PATH = '/nccloud/resources/workbench/public/common/main/index.html';
const PORTAL_PATH = WORKBENCH_PATH.replace('/nccloud/', '/yonbip/');

export const OPENING_NODES = {
  gl: { appcode: '20020401', pagecode: '20020401PAGE', modulePath: '/nccloud/resources/gl/openBalance/' },
  fa: { appcode: '201201504A', pagecode: '201201504A_list_1', modulePath: '/nccloud/resources/fa/' },
  ap: { appcode: '20080PBM402', pagecode: '20080PBM_LIST', modulePath: '/nccloud/resources/arap/payablebill/' },
  ar: { appcode: '20060RBM402', pagecode: '20060RBM_LIST', modulePath: '/nccloud/resources/arap/receivablebill/' },
  pay: { appcode: '20080EBM404', pagecode: '20080EBM_LIST', modulePath: '/nccloud/resources/arap/paybill/' },
  rec: { appcode: '20060GBM402', pagecode: '20060GBM_LIST', modulePath: '/nccloud/resources/arap/gatheringbill/' }
};

export const COMMON_NODES = [
  { appcode: '20020401', pagecode: '20020401PAGE', aliases: ['总账期初', '期初余额', 'GL Opening Balance', 'Opening Balance'] },
  { appcode: '201201504A', pagecode: '201201504A_list_1', aliases: ['固定资产卡片', 'FA Card', 'Asset Card'] },
  { appcode: '20080PBM402', pagecode: '20080PBM_LIST', aliases: ['期初应付单', '应付期初', 'Opening Payable'] },
  { appcode: '20060RBM402', pagecode: '20060RBM_LIST', aliases: ['期初应收单', '应收期初', 'Opening Receivable'] },
  { appcode: '20080EBM404', pagecode: '20080EBM_LIST', aliases: ['期初付款单', 'Opening Payment'] },
  { appcode: '20060GBM402', pagecode: '20060GBM_LIST', aliases: ['期初收款单', 'Opening Receipt', 'Opening Collection'] },
  { appcode: '10140ACCO', pagecode: '10140ACCO_main', aliases: ['会计科目-组织', '会计科目-财务组织', 'Account Title - Org', 'Account-Org'] },
  { appcode: '10140ACCG', pagecode: '10140ACCG_main', aliases: ['会计科目-集团', 'Account Title - Group'] },
  { appcode: '10180TM', pagecode: '10180TM_page', aliases: ['模板设置-集团', 'Template Setting - Group'] },
  { appcode: '10180TMO', pagecode: '10180TMO_page', aliases: ['模板设置-业务单元', 'Template Setting - Org'] },
  { appcode: '10140CUG', pagecode: '10140CUG_list', aliases: ['客户-集团', 'Customer - Group'] },
  { appcode: '10140SUG', pagecode: '10140SUG_list', aliases: ['供应商-集团', 'Supplier - Group'] },
  { appcode: '10140BACCO', pagecode: '10140BACCO_baseInfo', aliases: ['银行账户-财务组织', 'Bank Account - Org'] },
  { appcode: '10100DEPT', pagecode: '10100DEPT_dept', aliases: ['部门', 'Department'] },
  { appcode: '10140PSN', pagecode: '10140PSN_list', aliases: ['人员', 'Personnel', 'Staff'] },
  { appcode: '10140UDDO', pagecode: '10140UDDO_page', aliases: ['自定义档案-业务单元', 'User-defined File - Org'] },
  { appcode: '10140UDDDB', pagecode: '10140UDDDB_page', aliases: ['自定义档案定义', 'User-defined File Settings'] },
  { appcode: '10140IOIG', pagecode: '10140IOIG_tree', aliases: ['收支项目', 'Income/Expense Item'] },
  { appcode: '10100CC', pagecode: '10100CC_costcenter', aliases: ['成本中心', 'Cost Center'] }
];

export const MASTER_ARCHIVES = {
  customer: {
    kind: 'paged',
    appcode: '10140CUG',
    pagecode: '10140CUG_list',
    url: '/nccloud/uapbd/customer/querycustomer.do',
    autoOpenDefault: true
  },
  supplier: {
    kind: 'paged',
    appcode: '10140SUG',
    pagecode: '10140SUG_list',
    url: '/nccloud/uapbd/supplier/querypage.do',
    autoOpenDefault: true
  },
  bankacc: {
    kind: 'paged',
    appcode: '10140BACCO',
    pagecode: '10140BACCO_baseInfo',
    url: '/nccloud/uapbd/bankacc/queryGridData.do',
    autoOpenDefault: true,
    requiredFields: ['pkOrg']
  },
  dept_tree: {
    kind: 'tree',
    appcode: '10100DEPT',
    pagecode: '10100DEPT_dept',
    url: '/nccloud/baseapp/dept/treeQuery.do',
    autoOpenDefault: false,
    requiredFields: ['pkOrg'],
    completenessNote: 'treeQuery excludes disabled departments and omits detailed attributes; use dept_card for full record attributes.'
  },
  dept_card: {
    kind: 'card',
    appcode: '10100DEPT',
    pagecode: '10100DEPT_dept',
    url: '/nccloud/baseapp/dept/cardquery.do',
    autoOpenDefault: false,
    requiredFields: ['pkDept']
  },
  psndoc: {
    kind: 'paged',
    appcode: '10140PSN',
    pagecode: '10140PSN_list',
    url: '/nccloud/uapbd/psndoc/ListPsndocAction.do',
    autoOpenDefault: true
  },
  account: {
    kind: 'full',
    appcode: '10140ACCO',
    pagecode: '10140ACCO_main',
    url: '/nccloud/uapbd/account/ListAccountQuickAssistAction.do',
    autoOpenDefault: true,
    requiredFields: ['pkAccchart']
  },
  accass_items: {
    kind: 'full',
    appcode: '10140ACCO',
    pagecode: '10140ACCO_main',
    url: '/nccloud/uapbd/account/LoadAccAssItemsAction.do',
    autoOpenDefault: true
  },
  defdoc_list: {
    kind: 'paged',
    appcode: '10140UDDDB',
    pagecode: '10140UDDDB_page',
    url: '/nccloud/riamm/defdoclist/query.do',
    autoOpenDefault: true
  },
  defdoc: {
    kind: 'paged',
    appcode: '10140UDDO',
    pagecode: '10140UDDO_page',
    url: '/nccloud/baseapp/defdoc/query.do',
    autoOpenDefault: true,
    requiredFields: ['pkDefdoclist']
  },
  inoutbusiclass: {
    kind: 'tree',
    appcode: '10140IOIG',
    pagecode: '10140IOIG_tree',
    url: '/nccloud/uapbd/inoutbusiclass/InoutbusiclassTreeAction.do',
    autoOpenDefault: true
  },
  costcenter: {
    kind: 'tree',
    appcode: '10100CC',
    pagecode: '10100CC_costcenter',
    url: '/nccloud/uapbd/costcenter/loadtreedata.do',
    autoOpenDefault: true,
    requiredFields: ['pkOrg']
  }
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

// Strict accounting parser: missing, null, or empty values MUST throw so broken
// server responses can never silently sum to 0 and certify a false balance.
export function amountInCents(value, name = 'amount') {
  const raw = value && typeof value === 'object' ? (value.value ?? value.display) : value;
  if (typeof raw !== 'number' && typeof raw !== 'string') throw new Error(`Missing ${name}`);
  const text = String(raw).trim();
  if (!text) throw new Error(`Missing ${name}`);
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

export function clipPayload(value, maxChars = 10000) {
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

export function isLoginOrSsoUrl(u) {
  if (!u) return false;
  const href = typeof u === 'string' ? u : u.href || '';
  return /(?:login\.microsoftonline\.com|\/uap\/rbac\/login\/|\/sso\/login\b|\/cas\/login\b|\/oauth2\/.*authorize)/i.test(href);
}

export async function ensureNcCloudUrl(page, fallbackUrl, timeoutMs = 15000) {
  let current = null;
  try { current = new URL(await page.url()); } catch { /* about:blank or malformed */ }
  const isNcCloud = u => Boolean(u && /^https?:$/.test(u.protocol) && /^\/nccloud(?:\/|$)/.test(u.pathname) && !isLoginOrSsoUrl(u));
  const target = fallbackUrl ? new URL(fallbackUrl) : null;
  async function activeUrl(outer) {
    if (target && outer?.origin !== target.origin) {
      throw Object.assign(new Error('Advanced page is outside the run origin.'), { code: 'BROWSER_SITE_MISMATCH' });
    }
    if (outer.pathname !== PORTAL_PATH) return outer;
    const href = await waitFor(() => page.evaluate(() => {
      const doc = document.querySelector('iframe#forwardFrame')?.contentDocument;
      return doc?.body && doc.location.origin === location.origin && doc.location.href;
    }), timeoutMs, 'Advanced workbench frame is not ready');
    const inner = new URL(href);
    if (inner.origin !== outer.origin || inner.pathname !== WORKBENCH_PATH) {
      throw Object.assign(new Error('Expected the same-origin NC Cloud workbench.'), { code: 'NCC_WORKBENCH_UNAVAILABLE' });
    }
    return inner;
  }
  if (isLoginOrSsoUrl(current)) {
    throw Object.assign(
      new Error(`NC Cloud session requires login (current: ${current.href})`),
      { code: 'NCC_SESSION_EXPIRED', currentUrl: current.href }
    );
  }
  if (isNcCloud(current) || current?.pathname === PORTAL_PATH) return activeUrl(current);
  let navTarget = null;
  if (isNcCloud(target) || target?.pathname === PORTAL_PATH) {
    navTarget = target;
  } else if (target && /^https?:$/.test(target.protocol) && !isLoginOrSsoUrl(target) && (target.pathname === '/' || target.pathname === '')) {
    // Allow root-origin run_begin URLs (e.g. https://erp.example.test/) for 高级版 runs.
    navTarget = new URL(WORKBENCH_PATH, target.origin);
  }
  if (navTarget && typeof page.goto === 'function') {
    await page.goto(navTarget.href, { waitUntil: 'commit', timeout: timeoutMs });
    let after = null;
    try { after = new URL(await page.url()); } catch { /* ignore */ }
    if (isLoginOrSsoUrl(after)) {
      throw Object.assign(
        new Error(`NC Cloud redirected to login (current: ${after.href})`),
        { code: 'NCC_SESSION_EXPIRED', currentUrl: after.href }
      );
    }
    if (isNcCloud(after) || after?.pathname === PORTAL_PATH) return activeUrl(after);
  }
  throw new Error(`Open a YonBIP 高级版 NC Cloud page first (current: ${current?.href || 'unknown'})`);
}

export async function ensureWorkbenchReady(page, fallbackUrl, timeoutMs = 15000) {
  const current = await ensureNcCloudUrl(page, fallbackUrl, timeoutMs);
  const shell = new URL(WORKBENCH_PATH, current.origin);
  if (current.pathname !== WORKBENCH_PATH) {
    shell.hash = '#/';
    await page.goto(shell.href, { waitUntil: 'commit', timeout: timeoutMs });
  }
  const readyState = await waitFor(() => page.evaluate(() => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const href = root.location.href || '';
    if (/(?:login\.microsoftonline\.com|\/uap\/rbac\/login\/|\/sso\/login\b)/i.test(href)) {
      return { sessionExpired: true, message: `Redirected to login (${href})` };
    }
    const modalText = [...root.querySelectorAll('.nc-modal, .u-modal, .ant-modal, [role="dialog"]')]
      .filter(el => el && el.getClientRects && el.getClientRects().length > 0)
      .map(el => (el.innerText || '').replace(/\s+/g, ' ').trim())
      .join(' ');
    const bodyText = (root.body?.innerText || '').slice(0, 1200);
    const expired = (modalText + ' ' + bodyText).match(/用户会话已失效[^。！\n]*|异常退出警告[^。！\n]*|请重新登录[^。！\n]*|The user has not logged in[^\n.]*|Redirecting to the login page[^\n.]*|Session expired[^\n.]*|用户未登录[^\n.]*/i);
    if (expired) {
      return { sessionExpired: true, message: expired[0].trim() };
    }
    const nf = root.defaultView['nc-lightapp-front'];
    return typeof nf?.ajax === 'function';
  }), timeoutMs, 'NC Cloud workbench nc-lightapp-front.ajax is not ready; verify login state');
  if (readyState && typeof readyState === 'object' && readyState.sessionExpired) {
    throw Object.assign(
      new Error(`NC Cloud session expired: ${readyState.message}`),
      { code: 'NCC_SESSION_EXPIRED' }
    );
  }
  return shell;
}

export async function evalAjax(page, { url, data = {}, method = 'POST', target = 'auto', sysAppcode, timeoutMs = 15000 }) {
  return page.evaluate(({ url, data, method, target, sysAppcode, timeoutMs }) => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const href = root.location.href || '';
    if (/(?:login\.microsoftonline\.com|\/uap\/rbac\/login\/|\/sso\/login\b)/i.test(href)) {
      return { ok: false, targetUsed: null, success: false, reason: 'session_expired', code: 'NCC_SESSION_EXPIRED', error: `NC Cloud redirected to login (${href})` };
    }
    const frames = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
    if (frames.length > 1 && target !== 'top') return { ok: false, reason: 'ambiguous_frame', error: 'Multiple active business frames' };
    const frameWin = frames.length === 1 ? frames[0].contentWindow : null;
    const checkExpired = doc => {
      if (!doc) return null;
      const modals = [...doc.querySelectorAll('.nc-modal, .u-modal, .ant-modal, [role="dialog"]')]
        .filter(el => el && el.getClientRects && el.getClientRects().length > 0)
        .map(el => (el.innerText || '').replace(/\s+/g, ' ').trim())
        .join(' ');
      const probe = (modals + ' ' + (doc.body?.innerText || '').slice(0, 1200));
      const m = probe.match(/用户会话已失效[^。！\n]*|异常退出警告[^。！\n]*|请重新登录[^。！\n]*|The user has not logged in[^\n.]*|Redirecting to the login page[^\n.]*|Session expired[^\n.]*|用户未登录[^\n.]*/i);
      return m ? m[0].trim() : null;
    };
    const expiredMsg = checkExpired(root) || checkExpired(frameWin?.document);
    if (expiredMsg) {
      return { ok: false, targetUsed: null, success: false, reason: 'session_expired', code: 'NCC_SESSION_EXPIRED', error: `NC Cloud session expired: ${expiredMsg}` };
    }
    const topApi = root.defaultView['nc-lightapp-front'];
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
  const name = String(node.name || node.menuname || node.title || node.label || '').trim();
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

export async function workbenchCatalog(page, input = {}) {
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 20000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);
  const call = () => evalAjax(page, {
    url: '/nccloud/platform/appregister/queryworkbench.do',
    method: 'POST',
    target: input.target || 'top',
    data: {},
    timeoutMs
  });
  let res = await call();
  if (!res.ok && /nc-lightapp-front\.ajax is unavailable/i.test(res.error || '')) {
    await ensureWorkbenchReady(page, input.runUrl, timeoutMs);
    res = await call();
  }
  if (!res.ok) {
    return {
      ok: false,
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.code ? { code: res.code } : {}),
      error: res.error || 'queryworkbench.do failed'
    };
  }
  const items = flattenMenuItems(res.response?.data ?? res.response);
  return { ok: true, count: items.length, items };
}

function matchCommonNodeAliases(keyword) {
  const q = keyword.trim().toLowerCase();
  const out = [];
  for (const entry of COMMON_NODES) {
    if (entry.appcode.toLowerCase() === q || entry.aliases.some(a => a.toLowerCase().includes(q) || q.includes(a.toLowerCase()))) {
      out.push({ appcode: entry.appcode, pagecode: entry.pagecode, name: entry.aliases[0], aliases: entry.aliases, source: 'alias' });
    }
  }
  return out;
}

export async function searchNode(page, input = {}) {
  const keyword = requiredText(input.keyword, 'keyword');
  const limit = Number.isInteger(input.limit) && input.limit > 0 ? Math.min(input.limit, 50) : 20;
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 15000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);
  const callSearch = () => evalAjax(page, {
    url: '/nccloud/platform/appregister/searchmenuitem.do',
    method: 'POST',
    target: input.target || 'auto',
    sysAppcode: '10228888',
    data: { search_content: keyword, apptype: '1' },
    timeoutMs
  });
  let res = await callSearch();
  if (!res.ok && /nc-lightapp-front\.ajax is unavailable/i.test(res.error || '')) {
    await ensureWorkbenchReady(page, input.runUrl, timeoutMs);
    res = await callSearch();
  }
  if (!res.ok) {
    return {
      ok: false,
      keyword,
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.code ? { code: res.code } : {}),
      error: res.error || 'searchmenuitem.do failed'
    };
  }
  const all = flattenMenuItems(res.response?.data ?? res.response);
  if (all.length > 0) {
    return {
      ok: true,
      keyword,
      source: 'searchmenuitem',
      count: Math.min(all.length, limit),
      totalMatches: all.length,
      truncated: all.length > limit,
      items: all.slice(0, limit)
    };
  }
  // Bilingual / English-UI fallback: queryworkbench.do + built-in common node aliases.
  const aliasHits = matchCommonNodeAliases(keyword);
  const aliasCodes = new Set(aliasHits.map(a => a.appcode.toLowerCase()));
  const q = keyword.toLowerCase();
  const wb = await workbenchCatalog(page, { runUrl: input.runUrl, target: input.target || 'top', timeoutMs });
  if (wb.ok && wb.items.length) {
    const matched = wb.items.filter(item =>
      item.name.toLowerCase().includes(q) ||
      item.appcode.toLowerCase().includes(q) ||
      (item.pagecode && item.pagecode.toLowerCase().includes(q)) ||
      aliasCodes.has(item.appcode.toLowerCase())
    );
    if (matched.length > 0) {
      return {
        ok: true,
        keyword,
        source: 'workbench_fallback',
        count: Math.min(matched.length, limit),
        totalMatches: matched.length,
        truncated: matched.length > limit,
        items: matched.slice(0, limit)
      };
    }
  }
  if (aliasHits.length > 0) {
    return {
      ok: true,
      keyword,
      source: 'alias_fallback',
      count: Math.min(aliasHits.length, limit),
      totalMatches: aliasHits.length,
      truncated: aliasHits.length > limit,
      items: aliasHits.slice(0, limit)
    };
  }
  return {
    ok: true,
    keyword,
    source: 'searchmenuitem',
    count: 0,
    totalMatches: 0,
    truncated: false,
    items: []
  };
}

// Use the installed workbench search rather than fabricating a route. In the
// forwarded portal the menu supplies a third segment in the active node key.
async function chooseMenu(page, menu, timeoutMs) {
  const inputSelector = '.global-search-wrapper input.search-input, input.ant-select-search__field';
  await page.click(inputSelector);
  await page.fill(inputSelector, menu);
  return waitFor(() => page.evaluate(({ menu, inputSelector }) => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const visible = el => el.getClientRects().length && root.defaultView.getComputedStyle(el).visibility === 'visible';
    const inputs = [...root.querySelectorAll(inputSelector)].filter(visible);
    if (inputs.length !== 1 || inputs[0].value !== menu) return null;
    const options = root.querySelectorAll('.global-search-wrapper .search-result .menu-item a.item-text, .ant-select-dropdown-menu-item');
    const matches = [...options].filter(el => visible(el) && el.innerText.trim() === menu);
    if (!matches.length) return null;
    if (matches.length > 1) return { ok: false, reason: 'ambiguous_menu', count: matches.length };
    const [link] = matches;
    if (link.closest('[aria-disabled=true],.disabled,.ant-select-dropdown-menu-item-disabled')) {
      return { ok: false, reason: 'menu_disabled' };
    }
    link.click();
    return { ok: true };
  }, { menu, inputSelector }), timeoutMs, 'No unique visible workbench menu matched the full name');
}

export async function openMenu(page, { menu, marker, runUrl, timeoutMs = 15000 }) {
  const current = await ensureNcCloudUrl(page, runUrl, timeoutMs);
  if (current.pathname !== WORKBENCH_PATH) return { ok: false, reason: 'workbench_required' };
  const choice = await chooseMenu(page, menu, timeoutMs);
  if (!choice.ok) return choice;
  return waitFor(() => page.evaluate(({ menu, marker }) => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
    const doc = frame?.contentDocument;
    if (other || !doc?.body || doc.readyState === 'loading') return null;
    const nodeKey = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
    const activeTab = root.querySelector('.tab-wrapper-actived .tab-text')?.innerText.trim();
    const title = doc.querySelector('.bill-info-title, .title-search-detail h2, .header-title-search-area h2, h1, h2')?.innerText.trim();
    if (!nodeKey || (activeTab && activeTab !== menu)) return null;
    if (marker ? !doc.querySelector(marker)?.getClientRects().length : title !== menu) return null;
    if (!activeTab && title !== menu) return null;
    const frames = root === document ? ['#mainiframe'] : ['#forwardFrame', '#mainiframe'];
    return { ok: true, nodeKey, menu, activeTab, title, frames, framePath: doc.location.pathname };
  }, { menu, marker }), timeoutMs, 'Menu clicked; verify the active tab and business frame with ncc_inspect before continuing');
}

// One page-side reader for all three stages. The user may switch tabs
// between rounds, so each stage checks the active route and visible frame.
function listStage({ nodeKey, fields, stage }) {
  const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
  const visible = el => el.getClientRects().length && el.ownerDocument.defaultView.getComputedStyle(el).visibility === 'visible';
  const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(visible);
  const doc = frame?.contentDocument;
  const active = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
  if (other || !doc?.body || active !== nodeKey) return { ok: false, reason: 'wrong_node' };
  const find = selector => [...doc.querySelectorAll(selector)].filter(visible);
  const steps = [];
  for (const [key, value] of Object.entries(fields)) {
    const selector = '.search-item-wrap[name="' + CSS.escape(key) + '"] input[type=text]';
    const [control, duplicate] = find(selector);
    const type = control?.closest('.search-item-wrap').getAttribute('itemtype');
    if (duplicate || !['input', 'residtxt'].includes(type) || control.disabled || control.readOnly) {
      return { ok: false, reason: 'unavailable_text_filter', key };
    }
    if (stage === 'prepare') steps.push({ do: 'fill', selector, value });
    else if (control.value !== value) return { ok: false, reason: 'filter_changed', key };
  }
  // The WUI toast wrapper has zero height even while its contents are
  // visible. Only dismiss a completed list-query notification, never an
  // unknown prompt. Wait for removal before submitting the next query.
  const [notice, extra] = find('.toast-zijinyun-project .toast-modal');
  const feedback = notice?.innerText.trim();
  const match = feedback?.match(/查询成功[，,]\s*共\s*([\d,]+)\s*条/);
  const total = match ? Number(match[1].replace(/,/g, '')) : /未查询[出到]符合条件的数据/.test(feedback) ? 0 : null;
  if (stage === 'prepare') {
    if (notice && !extra && total !== null) {
      const close = notice.querySelector('.custom-btn-before-close .icon-guanbi');
      if (close && visible(close)) close.click();
    }
    return { ok: true, steps, frames: root === document ? ['#mainiframe'] : ['#forwardFrame', '#mainiframe'] };
  }
  if (stage === 'submit') {
    if (notice) return null;
    const [button, duplicate] = find('.search-button .search-component-searchBtn');
    if (!button || duplicate || button.disabled || button.closest('[aria-disabled=true],.disabled,[inert]')) return { ok: false, reason: 'query_unavailable' };
    button.click();
    return { ok: true };
  }

  // Results may be identical to the previous query. Require a fresh message
  // and matching pagination/rows rather than accepting the old grid.
  if (extra || !feedback) return null;
  if (total === null) return { ok: false, reason: 'query_unconfirmed', feedback: feedback.slice(0, 180) };
  const [footer, duplicate] = find('.wui-pagination');
  const pager = footer?.innerText.match(/共\s*([\d,]+)\s*条/);
  if (duplicate || !pager || Number(pager[1].replace(/,/g, '')) !== total) return null;
  const visibleRows = find('table.table-next-body tbody tr:not(.empty-table)').length;
  if (total ? !visibleRows : visibleRows || !find('tr.empty-table').length) return null;
  return { ok: true, nodeKey, total, visibleRows, emptyState: total === 0 };
}

export async function queryList(page, { runUrl, nodeKey, fields, timeoutMs = 15000 }, ui) {
  await ensureNcCloudUrl(page, runUrl, timeoutMs);
  const stage = name => page.evaluate(listStage, { stage: name, nodeKey, fields });
  const target = await stage('prepare');
  if (!target.ok) return target;
  const fill = await ui.runSteps({ runUrl, frames: target.frames, steps: target.steps });
  if (!fill.ok) return fill;
  const submit = await waitFor(() => stage('submit'), timeoutMs, 'Previous query message still visible; query not submitted');
  if (!submit.ok) return submit;
  return waitFor(() => stage('result'), timeoutMs, 'Query dispatched; check the filters and results with ncc_inspect');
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
    const found = await searchNode(page, { keyword, limit: 20, target: 'top', runUrl: input.runUrl, timeoutMs });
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
    return {
      ok: false,
      reason: openRes.reason || 'openapp_failed',
      ...(openRes.code ? { code: openRes.code } : {}),
      appcode,
      pagecode,
      error: openRes.error
    };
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

  const forwarded = new URL(await page.url()).pathname === PORTAL_PATH;
  if (forwarded) {
    if (!meta.menu) return { ok: false, reason: 'openapp_incomplete', appcode, pagecode: resolvedPagecode };
    const choice = await chooseMenu(page, meta.menu, timeoutMs);
    if (!choice.ok) return choice;
  } else await page.evaluate(({ nodeKey, relPath, appcode, pagecode, meta, hash }) => {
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

  const frameState = await waitFor(() => page.evaluate(({ hash, expectedNode, expectedPathPart, marker, requireAjax, forwarded }) => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const active = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
    if (forwarded ? active !== expectedNode && !active?.startsWith(expectedNode + '-') : root.location.hash !== hash) return null;
    const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
    if (other) return null;
    const doc = frame?.contentDocument;
    if (!doc?.body || doc.readyState === 'loading') return null;
    const frameUrl = frame.contentWindow?.location?.href || frame.src || '';
    if (expectedPathPart && !frameUrl.includes(expectedPathPart)) return null;
    if (marker && !doc.querySelector(marker)) return null;
    const hasAjax = typeof frame.contentWindow?.['nc-lightapp-front']?.ajax === 'function';
    if (requireAjax && !hasAjax) return null;
    return { frameUrl, hasAjax, active, hash: root.location.hash };
  }, { hash, expectedNode: nodeKey, expectedPathPart, marker: input.marker || null, requireAjax, forwarded }),
    timeoutMs, `NC Cloud node ${nodeKey} did not become ready within ${timeoutMs}ms`);

  return {
    ok: true,
    nodeKey: forwarded ? frameState.active : nodeKey,
    appcode,
    pagecode: resolvedPagecode,
    menu: meta.menu || '',
    module: meta.module || '',
    appid: meta.appid || '',
    pageurl: meta.pageurl || relPath,
    hash: forwarded ? frameState.hash : hash,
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
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.code ? { code: res.code } : {}),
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

  const sampleOnce = () => page.evaluate(({ maxRows, maxButtons, frameSelector }) => {
    const visible = el => Boolean(el && el.getClientRects && el.getClientRects().length > 0);
    const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim();
    const parseTotal = text => {
      const m = String(text || '').match(/(?:查询成功[，,]\s*)?共\s*([\d,]+)\s*条/i) ||
        String(text || '').match(/\bTotal\s*[:：]?\s*([\d,]+)/i);
      return m ? Number(m[1].replace(/,/g, '')) : null;
    };

    const topUrl = location.href;
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const frames = root === document ? [] : ['#forwardFrame'];
    const hash = root.location.hash || '';
    const nodeMatch = hash.match(/[?&#]page=([^&#]+)/i);
    const nodeKey = nodeMatch ? decodeURIComponent(nodeMatch[1]) : '';
    const hasTopAjax = typeof root.defaultView['nc-lightapp-front']?.ajax === 'function';
    const activeTab = clean(root.querySelector('.tab-wrapper-actived .tab-text')?.innerText);

    const [mainFrame, other] = [...root.querySelectorAll(frameSelector)].filter(visible);
    if (other) return { ok: false, reason: 'ambiguous_frame', nodeKey, activeTab };
    if (nodeKey && !mainFrame?.contentDocument?.body) return { ok: false, reason: 'frame_not_ready', nodeKey, activeTab };
    let doc = root;
    let frameUrl = '';
    let framePath = '';
    if (mainFrame?.contentDocument?.body) {
      doc = mainFrame.contentDocument;
      frames.push(frameSelector);
      frameUrl = doc.location.href;
      framePath = doc.location.pathname;
    }
    const hasFrameAjax = doc !== root && typeof doc.defaultView['nc-lightapp-front']?.ajax === 'function';

    const titleEl = doc.querySelector('.bill-info-title, .title-search-detail h2, .nc-bill-header-area .header-title-search-area, h1, h2');
    const title = clean(titleEl?.innerText || doc.title || '');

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

    const searchFields = [];
    const seenSearch = new Set();
    const pushSearch = (label, value, key, textFilter) => {
      const l = clean(label).slice(0, 40);
      const v = clean(value).slice(0, 80);
      if (!l && !v) return;
      const k = [key, l, v].join('|');
      if (seenSearch.has(k) || searchFields.length >= 25) return;
      seenSearch.add(k);
      searchFields.push({ ...(key ? { key } : {}), label: l, value: v, ...(textFilter ? { textFilter } : {}) });
    };
    const searchRoot = doc.querySelector('.nc-bill-search-area, .search-area, .NCC-search-area, .lightapp-component-search') || doc;
    for (const item of searchRoot.querySelectorAll('.search-item-wrap, .u-form-item, .form-item, .search-item, .refer-wrapper, .nc-search-item')) {
      if (!visible(item) || item.parentElement.closest('.search-item-wrap')) continue;
      const key = item.getAttribute('name');
      const label = item.querySelector('label, .form-item-label, .item-label, .refer-placeholder')?.innerText
        || item.querySelector('input')?.getAttribute('placeholder')
        || item.getAttribute('fieldid') || key || '';
      const inputEl = item.querySelector('input, textarea, select');
      if (inputEl?.type === 'password') continue;
      const tags = [...item.querySelectorAll('.u-tag, .refer-selected-item, .u-select-selection-selected-value, .refer-input, .refer .refer-name')]
        .filter(visible).map(el => clean(el.innerText)).filter(Boolean);
      const val = inputEl?.value || tags.join(', ') || '';
      const textFilter = !!key && item.matches('.search-item-wrap') &&
        ['input', 'residtxt'].includes(item.getAttribute('itemtype')) &&
        inputEl?.matches('input[type=text]') && visible(inputEl) && !inputEl.disabled && !inputEl.readOnly;
      pushSearch(label, val, key, textFilter);
    }

    const bodyText = clean(doc.body?.innerText || '');
    const pageTotal = parseTotal([...doc.querySelectorAll('.wui-pagination')].find(visible)?.innerText) ?? parseTotal(bodyText);
    const tables = [];
    const consumedTables = new Set();
    const toCells = tr => [...tr.querySelectorAll('td, th')].map(td => clean(td.innerText));

    const dataRow = tr => visible(tr) && !tr.matches('.empty-table, .u-table-placeholder');
    const readRow = (tr, headers, keyedHeaders) => {
      // WUI virtualizes offscreen columns with one spacer cell. Its position
      // is not a data column; colkey links only rendered cells to headers.
      if (keyedHeaders?.size) {
        const cells = [...tr.querySelectorAll('td[colkey]')];
        const pairs = cells.map(cell => {
          const key = cell.getAttribute('colkey');
          return [keyedHeaders.get(key) || key, clean(cell.innerText)];
        });
        if (pairs.length && new Set(pairs.map(([label]) => label)).size === pairs.length) return Object.fromEntries(pairs);
      }
      const cells = toCells(tr);
      // Keep column positions when a selection box is unlabelled or labels repeat.
      if (!headers.length || cells.length !== headers.length || new Set(headers).size !== headers.length) return cells;
      return Object.fromEntries(headers.map((h, i) => [h, cells[i]]));
    };
    // Both u-table and WUI table-next render the header and body in separate tables.
    for (const container of doc.querySelectorAll('.base-table-next, .u-table-content, .u-table-scroll, .nc-table, .lightapp-component-simpleTable')) {
      if (!visible(container) || tables.length >= 5) continue;
      const headerTbl = container.querySelector('.u-table-header table');
      const bodyTbl = container.querySelector('.u-table-body table, table.table-next-body');
      if (!headerTbl || !bodyTbl || headerTbl === bodyTbl || consumedTables.has(bodyTbl)) continue;
      const columns = [...headerTbl.querySelectorAll('thead th, tr:first-child th')];
      const headers = columns.map(th => clean(th.innerText) || th.getAttribute('colkey') || '');
      const keyedHeaders = new Map(columns.map((th, i) => [th.getAttribute('colkey'), headers[i]]).filter(([key]) => key));
      const bodyRows = [...bodyTbl.querySelectorAll('tbody tr')].filter(dataRow);
      const footerTbl = container.querySelector('.u-table-footer table');
      const footerRows = footerTbl ? [...footerTbl.querySelectorAll('tr')].filter(visible) : [];
      if (!headers.length && !bodyRows.length) continue;
      consumedTables.add(headerTbl);
      consumedTables.add(bodyTbl);
      if (footerTbl) consumedTables.add(footerTbl);
      const sampleRows = bodyRows.slice(0, maxRows).map(tr => readRow(tr, headers, keyedHeaders));
      const footerSummary = footerRows.length ? toCells(footerRows[0]) : null;
      tables.push({
        headers: headers.slice(0, 30),
        visibleRows: bodyRows.length,
        ...(footerSummary ? { footerSummary: footerSummary.slice(0, 30) } : {}),
        sampleRows
      });
    }

    for (const table of doc.querySelectorAll('table')) {
      if (!visible(table) || consumedTables.has(table) || tables.length >= 5) continue;
      const headers = [...table.querySelectorAll('thead th, tr:first-child th')].map(th => clean(th.innerText));
      const bodyRows = [...table.querySelectorAll('tbody tr')].filter(dataRow);
      const footerRows = [...table.querySelectorAll('tfoot tr')].filter(visible);
      if (!headers.length && !bodyRows.length) continue;
      const sampleRows = bodyRows.slice(0, maxRows).map(tr => readRow(tr, headers));
      const footerSummary = footerRows.length ? toCells(footerRows[0]) : null;
      tables.push({
        headers: headers.slice(0, 30),
        visibleRows: bodyRows.length,
        ...(footerSummary ? { footerSummary: footerSummary.slice(0, 30) } : {}),
        sampleRows
      });
    }

    const modals = [];
    for (const scopeDoc of (doc === root ? [root] : [doc, root])) {
      for (const modal of scopeDoc.querySelectorAll('.nc-modal, .u-modal, .wui-modal, .ant-modal, [role="dialog"]')) {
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

    const toasts = [];
    for (const scopeDoc of (doc === root ? [root] : [doc, root])) {
      for (const el of scopeDoc.querySelectorAll('.toast, .toast-zijinyun-project, .nc-message, .u-message, .wui-message, .ant-message-notice, .ant-notification-notice')) {
        if (!visible(el)) continue;
        const txt = clean(el.innerText);
        if (txt) toasts.push(txt.slice(0, 200));
        if (toasts.length >= 5) break;
      }
    }

    const expiredProbe = modals.map(m => m.text).join(' ') + ' ' + bodyText.slice(0, 1200);
    const expiredMatch = expiredProbe.match(/用户会话已失效[^。！\n]*|异常退出警告[^。！\n]*|请重新登录[^。！\n]*|The user has not logged in[^\n.]*|Redirecting to the login page[^\n.]*|Session expired[^\n.]*|用户未登录[^\n.]*/i);

    return {
      ok: !expiredMatch,
      ...(expiredMatch ? { sessionExpired: true, reason: 'session_expired', code: 'NCC_SESSION_EXPIRED', error: expiredMatch[0].trim() } : {}),
      topUrl,
      hash,
      nodeKey,
      activeTab,
      frames,
      frameUrl,
      framePath,
      iframeCount: root.querySelectorAll('iframe').length,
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

  let result = await sampleOnce();
  if (input.waitReady !== false && result && !result.sessionExpired &&
      !result.hasTopAjax && !result.hasFrameAjax && !result.title &&
      !(result.buttons && result.buttons.length) && !(result.tables && result.tables.length) &&
      !(result.modals && result.modals.length)) {
    const deadline = Date.now() + Math.min(timeoutMs, 4000);
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 250));
      result = await sampleOnce();
      if (!result || result.sessionExpired || result.hasTopAjax || result.hasFrameAjax || result.title ||
          (result.buttons && result.buttons.length) || (result.tables && result.tables.length) ||
          (result.modals && result.modals.length)) {
        break;
      }
    }
  }
  return result;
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

export function extractRowsAndTotal(body) {
  if (!body || typeof body !== 'object') return { rows: null, total: null };
  let rows = null;
  let totalRaw = null;
  if (Array.isArray(body.list_head?.rows)) {
    rows = body.list_head.rows;
    totalRaw = body.list_head.pageinfo?.total ?? (Array.isArray(body.list_head.allpks) ? body.list_head.allpks.length : null);
  } else if (Array.isArray(body.pageVO?.pageData)) {
    rows = body.pageVO.pageData;
    totalRaw = body.pageVO.recordCount ?? body.pageVO.total ?? null;
  } else if (Array.isArray(body.pageVO?.rows)) {
    rows = body.pageVO.rows;
    totalRaw = body.pageVO.recordCount ?? body.pageVO.total ?? null;
  } else if (Array.isArray(body.rows)) {
    rows = body.rows;
    totalRaw = body.pageinfo?.total ?? body.total ?? body.recordCount ?? null;
  } else {
    // Support grid-keyed NC Cloud responses such as data.<gridId>.rows (e.g. defdoclist, bankaccount, supplier_baseInfo).
    for (const val of Object.values(body)) {
      if (val && typeof val === 'object' && Array.isArray(val.rows)) {
        rows = val.rows;
        totalRaw = val.pageinfo?.total ?? (Array.isArray(val.allpks) ? val.allpks.length : null) ?? body.total ?? null;
        break;
      }
    }
  }
  let total = null;
  if (totalRaw !== undefined && totalRaw !== null && totalRaw !== '') {
    const parsed = Number(totalRaw);
    if (Number.isSafeInteger(parsed) && parsed >= 0) total = parsed;
  }
  return { rows, total };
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
  let hitPageLimit = false;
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
    const { rows, total: pageTotal } = extractRowsAndTotal(res.response?.data);
    if (!Array.isArray(rows)) {
      throw new Error('Malformed or empty FA querylist.do response');
    }
    if (pageTotal !== null) total = pageTotal;
    allRows.push(...rows);
    const doneByTotal = total !== null && allRows.length >= total;
    const doneByShortPage = rows.length < pageSize;
    if (doneByTotal || doneByShortPage) break;
    if (pageIndex === maxPages - 1) hitPageLimit = true;
  }

  if (total === null) {
    return {
      ok: false,
      reason: hitPageLimit ? 'page_limit_reached' : 'missing_total',
      pkOrg,
      pagecode,
      total: null,
      fetchedRows: allRows.length,
      complete: false,
      ...(hitPageLimit ? { truncatedByMaxPages: true } : {})
    };
  }
  if (hitPageLimit || allRows.length !== total) {
    return {
      ok: false,
      reason: hitPageLimit ? 'page_limit_reached' : 'incomplete_rows',
      pkOrg,
      pagecode,
      total,
      fetchedRows: allRows.length,
      complete: false,
      ...(hitPageLimit ? { truncatedByMaxPages: true } : {})
    };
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
    if (!code) throw new Error('Missing FA card code');
    if (seen.has(code)) duplicateCodes.push(code);
    else seen.add(code);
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

  let ok = duplicateCodes.length === 0;
  if (input.expectedCount !== undefined) ok = ok && total === input.expectedCount;
  if (input.expectedOriginSum !== undefined) {
    ok = ok && originCents === amountInCents(input.expectedOriginSum, 'expectedOriginSum');
  }

  return {
    ok,
    pkOrg,
    pagecode,
    total,
    fetchedRows: allRows.length,
    complete: true,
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
  if (!['ap', 'ar', 'pay', 'rec'].includes(side)) throw new Error('side must be ap, ar, pay, or rec');
  const spec = OPENING_NODES[side];
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 20000;
  const maxSampleRows = Number.isInteger(input.maxSampleRows) && input.maxSampleRows > 0
    ? Math.min(input.maxSampleRows, 30) : 10;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  const currentModuleOk = await page.evaluate(modulePath => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
    if (other) throw new Error('Multiple active business frames');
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
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
    if (other) throw new Error('Multiple active business frames');
    const doc = frame?.contentDocument;
    if (!doc?.body || doc.readyState === 'loading') return { notReady: true };
    const actualPath = frame.contentWindow?.location?.pathname || '';
    if (!actualPath.startsWith(modulePath)) return { wrongModule: true, actualPath };

    const bodyText = clean(doc.body.innerText || '');
    const totalMatch = bodyText.match(/(?:查询成功[，,]\s*)?共\s*([\d,]+)\s*条/i) ||
      bodyText.match(/\bTotal\s*[:：]?\s*([\d,]+)/i);
    let parsedTotal = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null;
    const emptyState = /暂无数据|No\s+data/i.test(bodyText);

    const searchFields = [];
    const seenSearch = new Set();
    const searchRoot = doc.querySelector('.nc-bill-search-area, .search-area, .NCC-search-area, .lightapp-component-search') || doc;
    for (const item of searchRoot.querySelectorAll('.search-item-wrap, .u-form-item, .form-item, .search-item, .refer-wrapper, .nc-search-item')) {
      if (!visible(item) || item.parentElement.closest('.search-item-wrap')) continue;
      const label = clean(item.querySelector('label, .form-item-label, .item-label, .refer-placeholder')?.innerText
        || item.querySelector('input')?.getAttribute('placeholder')
        || item.getAttribute('fieldid') || '');
      const tags = [...item.querySelectorAll('.u-tag, .refer-selected-item, .u-select-selection-selected-value, .refer-input')]
        .filter(visible).map(el => clean(el.innerText)).filter(Boolean);
      const val = clean(item.querySelector('input, textarea, select')?.value || tags.join(', ') || '');
      const k = label + '|' + val;
      if ((label || val) && !seenSearch.has(k)) {
        seenSearch.add(k);
        searchFields.push({ label, value: val });
      }
      if (searchFields.length >= 25) break;
    }

    let headers = [];
    let rows = [];
    let footerRow = null;
    let dataSource = 'dom';

    // 1. Prefer split u-table pairing (.u-table-header + .u-table-body) used by NC Cloud grids.
    for (const container of doc.querySelectorAll('.base-table-next, .u-table-content, .u-table-scroll, .nc-table, .lightapp-component-simpleTable')) {
      if (!visible(container)) continue;
      const hTbl = container.querySelector('.u-table-header table');
      const bTbl = container.querySelector('.u-table-body table, table.table-next-body');
      if (!hTbl || !bTbl || hTbl === bTbl) continue;
      const h = [...hTbl.querySelectorAll('thead th, tr:first-child th')].map(th => clean(th.innerText));
      const bRows = [...bTbl.querySelectorAll('tbody tr:not(.empty-table)')].filter(visible);
      if (h.length || bRows.length) {
        headers = h;
        for (const tr of bRows) {
          const cells = [...tr.querySelectorAll('td')].map(td => clean(td.innerText));
          if (!cells.length) continue;
          if (cells.some(c => /^(?:合计|Total)$/i.test(c))) {
            footerRow = cells;
            continue;
          }
          rows.push(cells);
        }
        const fTbl = container.querySelector('.u-table-footer tr, tfoot tr');
        if (!footerRow && fTbl) footerRow = [...fTbl.querySelectorAll('td, th')].map(td => clean(td.innerText));
        dataSource = 'split_table';
        break;
      }
    }

    // 2. Fallback to standard single <table>.
    if (!rows.length && dataSource !== 'split_table') {
      const candidateTables = [...doc.querySelectorAll('table')].filter(visible);
      candidateTables.sort((a, b) => {
        const aBody = a.querySelectorAll('tbody tr').length;
        const bBody = b.querySelectorAll('tbody tr').length;
        if (bBody !== aBody) return bBody - aBody;
        return b.querySelectorAll('th').length - a.querySelectorAll('th').length;
      });
      const table = candidateTables[0] || null;
      if (table) {
        if (!headers.length) headers = [...table.querySelectorAll('thead th, tr:first-child th')].map(th => clean(th.innerText));
        const allBodyRows = [...table.querySelectorAll('tbody tr:not(.empty-table)')].filter(visible);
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
    }

    // 3. React Fiber table fallback when DOM rows are virtualized or split across fixed panes.
    let reactRows = null;
    if (!rows.length) {
      const hotEls = [...doc.querySelectorAll('[id^="hot-key-"]')];
      for (const el of hotEls) {
        const gridId = el.id.slice('hot-key-'.length);
        const fKey = Object.keys(el).find(k => k.startsWith('__reactInternalInstance$') || k.startsWith('__reactFiber$'));
        if (!fKey) continue;
        let fiber = el[fKey];
        let depth = 0;
        while (fiber && depth < 60) {
          const tbl = fiber.stateNode?.props?.table;
          if (tbl && typeof tbl.getAllTableData === 'function') {
            try {
              const td = tbl.getAllTableData(gridId);
              if (Array.isArray(td?.rows) && td.rows.length) {
                reactRows = td.rows;
                if (parsedTotal === null && typeof tbl.getTablePageInfo === 'function') {
                  const pi = tbl.getTablePageInfo(gridId);
                  if (pi?.total !== undefined && pi?.total !== null && Number.isSafeInteger(Number(pi.total))) {
                    parsedTotal = Number(pi.total);
                  }
                }
                dataSource = 'react_fiber';
                break;
              }
            } catch { /* try next */ }
          }
          fiber = fiber.return;
          depth++;
        }
        if (reactRows) break;
      }
    }

    const findCol = pattern => headers.findIndex(h => pattern.test(h));
    const codeCol = findCol(/单据编号|单据号|Bill\s*No|Voucher\s*No|Code/i);
    const currCol = findCol(/币种|Currency/i);
    const localCol = findCol(/组织本币|本币金额|本币余额|本币|Local\s*Amount|Local\s*Balance/i);

    if (reactRows) {
      const pickVal = (vals, ...keys) => {
        for (const k of keys) {
          const v = vals?.[k];
          if (v !== undefined && v !== null) {
            const s = clean(typeof v === 'object' ? (v.display ?? v.value ?? '') : v);
            if (s !== '') return s;
          }
        }
        return '';
      };
      const pickNum = (vals, ...keys) => {
        for (const k of keys) {
          const v = vals?.[k];
          if (v !== undefined && v !== null) {
            const s = clean(typeof v === 'object' ? (v.value ?? v.display ?? '') : v);
            if (s !== '') return s;
          }
        }
        return '';
      };
      const parsedFromReact = reactRows.map(r => {
        const vals = r?.values || r || {};
        return {
          code: pickVal(vals, 'billno', 'code', 'vbillcode'),
          currency: pickVal(vals, 'pk_currtype', 'currtype'),
          localAmount: pickNum(vals, 'local_money', 'local_money_cr', 'local_money_de', 'local_balance', 'money')
        };
      });
      return {
        actualPath,
        dataSource,
        parsedTotal,
        emptyState,
        searchFields,
        headers,
        columns: { codeCol: 0, currCol: 1, localCol: 2 },
        visibleCount: parsedFromReact.length,
        parsedRows: parsedFromReact,
        sampleRows: parsedFromReact.slice(0, maxSampleRows),
        footerSummary: footerRow
          ? (headers.length && footerRow.length === headers.length
            ? Object.fromEntries(headers.map((h, i) => [h || `col_${i}`, footerRow[i]]).filter(([, v]) => v))
            : footerRow.filter(Boolean))
          : null
      };
    }

    const parsedRows = rows.map(cells => ({
      code: codeCol >= 0 ? (cells[codeCol] || '') : (cells[1] || cells[0] || ''),
      currency: currCol >= 0 ? (cells[currCol] || '') : '',
      localAmount: localCol >= 0 ? (cells[localCol] || '') : '',
      cells
    }));

    return {
      actualPath,
      dataSource,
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

function flattenMasterTree(nodes, out = [], depth = 0) {
  if (!Array.isArray(nodes) || depth > 20) return out;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    out.push({
      id: String(node.refpk ?? node.id ?? node.pk ?? '').trim(),
      code: String(node.refcode ?? node.code ?? '').trim(),
      name: String(node.refname ?? node.name ?? node.title ?? '').trim(),
      ...(node.pid ? { pid: String(node.pid) } : {})
    });
    if (Array.isArray(node.children)) flattenMasterTree(node.children, out, depth + 1);
  }
  return out;
}

export function normalizeMasterRow(archive, row) {
  const bag = row?.values || row || {};
  const scalar = key => {
    const v = bag[key];
    if (v == null) return '';
    if (typeof v === 'object') return String(v.value ?? v.display ?? '').trim();
    return String(v).trim();
  };
  const disp = key => {
    const v = bag[key];
    if (v == null) return '';
    if (typeof v === 'object') return String(v.display ?? v.value ?? '').trim();
    return String(v).trim();
  };
  if (archive === 'bankacc') {
    return {
      code: scalar('code'),
      name: scalar('name'),
      accnum: scalar('accnum'),
      combineaccnum: scalar('combineaccnum'),
      enablestate: disp('enablestate'),
      bankType: disp('pk_banktype'),
      bankTypePk: scalar('pk_banktype'),
      bankDoc: disp('pk_bankdoc'),
      bankDocPk: scalar('pk_bankdoc')
    };
  }
  if (archive === 'account') {
    const assRaw = bag.accass?.value;
    const accass = Array.isArray(assRaw)
      ? assRaw.map(item => ({ pk_entity: item.pk_entity, isempty: item.isempty, isnonleafused: item.isnonleafused }))
      : [];
    return {
      code: scalar('code'),
      name: scalar('name'),
      pk_accasoa: scalar('pk_accasoa'),
      pk_account: scalar('pk_account'),
      pk_currentchart: scalar('pk_currentchart'),
      accass
    };
  }
  const out = {};
  for (const [k, v] of Object.entries(bag)) {
    if (v == null) continue;
    if (typeof v === 'object' && !Array.isArray(v) && ('value' in v || 'display' in v)) {
      const val = v.value ?? '';
      const d = v.display;
      out[k] = d !== undefined && d !== null && String(d) !== String(val)
        ? { value: val, display: d }
        : val;
    } else if (typeof v !== 'object') {
      out[k] = v;
    }
  }
  return out;
}

function buildMasterPayload(archive, spec, input, pageIndex, pageSize) {
  const pagecode = input.pagecode || spec.pagecode;
  const appcode = input.appcode || spec.appcode;
  const extra = input.extraData && typeof input.extraData === 'object' ? input.extraData : {};
  if (archive === 'bankacc') {
    return {
      pagecode,
      pageInfo: { pageIndex, pageSize },
      querycondition: {
        logic: 'and',
        conditions: [{ field: 'pk_org', oprtype: '=', value: { firstvalue: input.pkOrg, secondvalue: '' } }]
      },
      ...extra
    };
  }
  if (archive === 'dept_tree') {
    return { pk_org: input.pkOrg, enablestate: input.enablestate ?? 'Y', ...extra };
  }
  if (archive === 'dept_card') {
    return { pk_dept: input.pkDept, ...extra };
  }
  if (archive === 'account') {
    return {
      pk_accchart: input.pkAccchart,
      title: input.keyword || '',
      nodetype: input.nodetype || 'org',
      pagecode,
      appcode,
      listNodeKey: 'listtemp',
      cardNodeKey: 'cardtemp',
      ...extra
    };
  }
  if (archive === 'accass_items') {
    return { ...extra };
  }
  if (archive === 'defdoc_list') {
    // Must pass flat pageIndex/pageSize; nested pageInfo gets clamped to 10 by server.
    return {
      pagecode,
      showOfff: Boolean(input.includeDisabled),
      pageIndex: String(pageIndex),
      pageSize: String(pageSize),
      ...extra
    };
  }
  if (archive === 'defdoc') {
    return {
      pageInfo: { pageIndex, pageSize, desc: '', asc: '' },
      pk_defdoclist: input.pkDefdoclist,
      enablestate: input.enablestate ?? '2',
      ...(input.pkOrg ? { pk_org: input.pkOrg } : {}),
      ...extra
    };
  }
  if (archive === 'inoutbusiclass') {
    return { ...(input.pkOrg ? { pk_org: input.pkOrg } : {}), ...extra };
  }
  if (archive === 'costcenter') {
    return { pk_org: input.pkOrg, enablestate: input.enablestate ?? 'Y', ...extra };
  }
  // customer, supplier, psndoc
  return {
    pagecode,
    pageInfo: { pageIndex, pageSize },
    ...(input.pkOrg ? { pk_org: input.pkOrg } : {}),
    ...(input.oid ? { oid: input.oid } : {}),
    querycondition: {
      logic: 'and',
      conditions: input.pkOrg
        ? [{ field: 'pk_org', oprtype: '=', value: { firstvalue: input.pkOrg, secondvalue: '' } }]
        : []
    },
    ...extra
  };
}

export async function masterQuery(page, input = {}) {
  const archive = requiredText(input.archive, 'archive');
  const spec = MASTER_ARCHIVES[archive];
  if (!spec) throw new Error(`Unsupported archive: ${archive}`);
  for (const field of spec.requiredFields || []) {
    requiredText(input[field], field);
  }
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 25000;
  const pageSize = Number.isInteger(input.pageSize) && input.pageSize > 0 ? Math.min(input.pageSize, 2000) : 500;
  const maxPages = Number.isInteger(input.maxPages) && input.maxPages > 0 ? Math.min(input.maxPages, 20) : 10;
  const maxReturnRows = Number.isInteger(input.maxReturnRows) && input.maxReturnRows > 0
    ? Math.min(input.maxReturnRows, 200) : 50;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  const shouldOpen = input.autoOpen === undefined ? spec.autoOpenDefault : Boolean(input.autoOpen);
  if (shouldOpen) {
    const opened = await openNode(page, {
      appcode: input.appcode || spec.appcode,
      pagecode: input.pagecode || spec.pagecode,
      requireAjax: true,
      runUrl: input.runUrl,
      timeoutMs
    });
    if (!opened.ok) return { ok: false, archive, stage: 'open_node', ...opened };
  }

  const target = shouldOpen ? 'frame' : (input.target || 'auto');

  if (spec.kind === 'card') {
    const payload = buildMasterPayload(archive, spec, input, 0, pageSize);
    const res = await evalAjax(page, { url: spec.url, method: 'POST', target, data: payload, timeoutMs });
    if (!res.ok) return { ok: false, archive, url: spec.url, error: res.error };
    const body = res.response?.data;
    if (!body || typeof body !== 'object') throw new Error(`Malformed ${archive} card response`);
    return { ok: true, archive, url: spec.url, complete: true, record: body };
  }

  if (spec.kind === 'tree') {
    const payload = buildMasterPayload(archive, spec, input, 0, pageSize);
    const res = await evalAjax(page, { url: spec.url, method: 'POST', target, data: payload, timeoutMs });
    if (!res.ok) return { ok: false, archive, url: spec.url, error: res.error };
    const rawTree = res.response?.data;
    if (!Array.isArray(rawTree)) throw new Error(`Malformed ${archive} tree response`);
    const flat = flattenMasterTree(rawTree);
    const filtered = filterMasterRows(flat, input);
    return {
      ok: true,
      archive,
      url: spec.url,
      total: flat.length,
      fetchedRows: flat.length,
      complete: true,
      matchedCount: filtered.length,
      truncatedRows: filtered.length > maxReturnRows,
      rows: filtered.slice(0, maxReturnRows),
      ...(spec.completenessNote ? { completenessNote: spec.completenessNote } : {})
    };
  }

  if (spec.kind === 'full') {
    const payload = buildMasterPayload(archive, spec, input, 0, pageSize);
    const res = await evalAjax(page, { url: spec.url, method: 'POST', target, data: payload, timeoutMs });
    if (!res.ok) return { ok: false, archive, url: spec.url, error: res.error };
    const body = res.response?.data;
    const rawRows = Array.isArray(body) ? body : extractRowsAndTotal(body).rows;
    if (!Array.isArray(rawRows)) throw new Error(`Malformed ${archive} response`);
    const normalized = rawRows.map(r => normalizeMasterRow(archive, r));
    const filtered = filterMasterRows(normalized, input);
    return {
      ok: true,
      archive,
      url: spec.url,
      total: normalized.length,
      fetchedRows: normalized.length,
      complete: true,
      matchedCount: filtered.length,
      truncatedRows: filtered.length > maxReturnRows,
      rows: filtered.slice(0, maxReturnRows)
    };
  }

  // Paged list archives: fail closed if response is malformed, total is missing, or maxPages cap is hit.
  const allRows = [];
  let total = null;
  let hitPageLimit = false;
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    const payload = buildMasterPayload(archive, spec, input, pageIndex, pageSize);
    const res = await evalAjax(page, { url: spec.url, method: 'POST', target, data: payload, timeoutMs });
    if (!res.ok) return { ok: false, archive, url: spec.url, pageIndex, error: res.error };
    const { rows, total: pageTotal } = extractRowsAndTotal(res.response?.data);
    if (!Array.isArray(rows)) throw new Error(`Malformed or empty ${archive} response`);
    if (pageTotal !== null) total = pageTotal;
    allRows.push(...rows);
    const doneByTotal = total !== null && allRows.length >= total;
    const doneByShortPage = rows.length < pageSize;
    if (doneByTotal || doneByShortPage) break;
    if (pageIndex === maxPages - 1) hitPageLimit = true;
  }

  if (total === null) {
    return {
      ok: false,
      reason: hitPageLimit ? 'page_limit_reached' : 'missing_total',
      archive,
      url: spec.url,
      total: null,
      fetchedRows: allRows.length,
      complete: false,
      ...(hitPageLimit ? { truncatedByMaxPages: true } : {})
    };
  }
  if (hitPageLimit || allRows.length !== total) {
    return {
      ok: false,
      reason: hitPageLimit ? 'page_limit_reached' : 'incomplete_rows',
      archive,
      url: spec.url,
      total,
      fetchedRows: allRows.length,
      complete: false,
      ...(hitPageLimit ? { truncatedByMaxPages: true } : {})
    };
  }

  const normalized = allRows.map(r => normalizeMasterRow(archive, r));
  const filtered = filterMasterRows(normalized, input);
  return {
    ok: true,
    archive,
    url: spec.url,
    total,
    fetchedRows: allRows.length,
    complete: true,
    matchedCount: filtered.length,
    truncatedRows: filtered.length > maxReturnRows,
    rows: filtered.slice(0, maxReturnRows)
  };
}

export function filterMasterRows(rows, input) {
  let out = rows;
  if (Array.isArray(input.codes) && input.codes.length) {
    const want = new Set(input.codes.map(c => String(c).trim().toLowerCase()).filter(Boolean));
    out = out.filter(r => want.has(String(r.code ?? '').trim().toLowerCase()));
  }
  if (typeof input.keyword === 'string' && input.keyword.trim()) {
    const kw = input.keyword.trim().toLowerCase();
    out = out.filter(r => JSON.stringify(r).toLowerCase().includes(kw));
  }
  return out;
}
