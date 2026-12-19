// YonBIP 高级版 / NC Cloud configuration snapshot, preview & guarded apply runtime.
// Runs inside ego-browser nodejs (or unit tests with a mock Page).

import {
  ensureNcCloudUrl,
  evalAjax,
  openNode,
  workbenchCatalog,
  masterQuery,
  extractRowsAndTotal,
  normalizeMasterRow
} from './ncc-core.mjs';

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

export function normalizeTemplateAreas(raw) {
  const areas = [];
  let oid = null;
  let queryAreaCode = null;
  let tableAreaCode = null;

  const pushArea = (code, rawArea) => {
    if (!rawArea || typeof rawArea !== 'object') return;
    const rawItems = Array.isArray(rawArea.items) ? rawArea.items : (Array.isArray(rawArea.fields) ? rawArea.fields : null);
    if (!rawItems) return;
    if (!oid && typeof rawArea.oid === 'string' && rawArea.oid.trim()) oid = rawArea.oid.trim();
    const moduletype = String(rawArea.moduletype || rawArea.areatype || '').trim();
    if (!queryAreaCode && /search/i.test(moduletype)) queryAreaCode = code;
    if (!tableAreaCode && /table/i.test(moduletype)) tableAreaCode = code;
    const fields = rawItems.map(item => ({
      code: String(item.attrcode || item.code || item.fieldid || '').trim(),
      label: String(item.label || item.showname || item.name || '').trim(),
      visible: item.visible === undefined ? true : Boolean(item.visible),
      required: Boolean(item.required),
      disabled: Boolean(item.disabled),
      ...(item.itemtype ? { itemtype: String(item.itemtype) } : {}),
      ...(item.datatype !== undefined && item.datatype !== null ? { datatype: String(item.datatype) } : {})
    })).filter(f => f.code);
    areas.push({ code, moduletype, ...(rawArea.oid ? { oid: String(rawArea.oid) } : {}), fieldCount: fields.length, fields });
  };

  if (raw && typeof raw === 'object') {
    if (typeof raw.oid === 'string' && raw.oid.trim()) oid = raw.oid.trim();
    const root = raw.template && typeof raw.template === 'object' ? raw.template : raw;
    if (Array.isArray(root.areas)) {
      for (const a of root.areas) pushArea(String(a.code || a.areacode || a.id || ''), a);
    } else {
      for (const [k, v] of Object.entries(root)) {
        if (k === 'code' || k === 'name' || k === 'pageid' || k === 'oid') continue;
        pushArea(k, v);
      }
    }
  }
  const fieldCount = areas.reduce((sum, a) => sum + a.fieldCount, 0);
  return { oid, queryAreaCode, tableAreaCode, fieldCount, areas };
}

export function selectTemplateFields(areas, select) {
  const flat = [];
  for (const area of areas) {
    if (select.area && area.code !== select.area) continue;
    for (const field of area.fields) {
      flat.push({ area: area.code, ...field });
    }
  }
  const expected = select.expected || {};
  const results = select.fields.map(fieldCode => {
    const matches = flat.filter(f => f.code === fieldCode);
    if (matches.length !== 1) {
      return { field: fieldCode, status: matches.length ? 'ambiguous' : 'missing', count: matches.length };
    }
    const row = matches[0];
    const differences = Object.keys(expected).filter(k => row[k] !== expected[k]);
    return {
      field: fieldCode,
      area: row.area,
      label: row.label,
      visible: row.visible,
      required: row.required,
      disabled: row.disabled,
      status: differences.length ? 'different' : 'ok',
      differences
    };
  });
  return {
    ...(select.area ? { area: select.area } : {}),
    count: results.length,
    matched: results.filter(r => r.status === 'ok').length,
    fields: results
  };
}

export function selectAccountAux(accounts, auxItems, select) {
  const auxByPk = new Map(auxItems.map(item => [item.pk_accassitem, item]));
  const targetAux = (select.auxPk || select.auxCode)
    ? auxItems.find(item => (select.auxPk && item.pk_accassitem === select.auxPk) ||
        (select.auxCode && item.code === select.auxCode))
    : null;
  if ((select.auxPk || select.auxCode) && !targetAux) {
    return {
      ok: false,
      reason: 'aux_item_not_found',
      auxCode: select.auxCode || null,
      auxPk: select.auxPk || null
    };
  }
  const expected = select.expected || {};
  const results = select.accountCodes.map(accountCode => {
    const matches = accounts.filter(a => a.code === accountCode);
    if (matches.length !== 1) {
      return { accountCode, status: matches.length ? 'ambiguous' : 'missing', count: matches.length };
    }
    const acct = matches[0];
    const enrichedAux = (acct.accass || []).map(a => ({
      ...a,
      auxCode: auxByPk.get(a.pk_entity)?.code || '',
      auxName: auxByPk.get(a.pk_entity)?.name || ''
    }));
    if (!targetAux) {
      return {
        accountCode,
        name: acct.name,
        pk_accasoa: acct.pk_accasoa,
        pk_account: acct.pk_account,
        auxCount: enrichedAux.length,
        accass: enrichedAux,
        status: 'ok',
        differences: []
      };
    }
    const hit = enrichedAux.find(a => a.pk_entity === targetAux.pk_accassitem);
    const actual = {
      attached: Boolean(hit),
      isempty: hit ? Boolean(hit.isempty) : null,
      isnonleafused: hit ? Boolean(hit.isnonleafused) : null
    };
    const differences = Object.keys(expected).filter(k => actual[k] !== expected[k]);
    return {
      accountCode,
      name: acct.name,
      pk_accasoa: acct.pk_accasoa,
      pk_account: acct.pk_account,
      auxCode: targetAux.code,
      auxPk: targetAux.pk_accassitem,
      auxName: targetAux.name,
      ...actual,
      status: differences.length ? 'different' : 'ok',
      differences
    };
  });
  return {
    ok: results.every(r => r.status === 'ok'),
    ...(targetAux ? { auxItem: { code: targetAux.code, name: targetAux.name, pk_accassitem: targetAux.pk_accassitem } } : {}),
    count: results.length,
    matched: results.filter(r => r.status === 'ok').length,
    accounts: results
  };
}

async function readAccountAuxLive(page, input, timeoutMs) {
  const pkAccchart = requiredText(input.pkAccchart, 'pkAccchart');
  const appcode = input.appcode || '10140ACCO';
  const pagecode = input.pagecode || '10140ACCO_main';
  if (input.autoOpen !== false) {
    const opened = await openNode(page, { appcode, pagecode, requireAjax: true, runUrl: input.runUrl, timeoutMs });
    if (!opened.ok) return { ok: false, stage: 'open_node', ...opened };
  }
  const target = input.autoOpen !== false ? 'frame' : (input.target || 'auto');
  const [itemsRes, acctRes] = await Promise.all([
    evalAjax(page, {
      url: '/nccloud/uapbd/account/LoadAccAssItemsAction.do',
      method: 'POST',
      target,
      data: {},
      timeoutMs
    }),
    evalAjax(page, {
      url: '/nccloud/uapbd/account/ListAccountQuickAssistAction.do',
      method: 'POST',
      target,
      data: {
        pk_accchart: pkAccchart,
        title: input.keyword || '',
        nodetype: input.nodetype || 'org',
        pagecode,
        appcode,
        listNodeKey: 'listtemp',
        cardNodeKey: 'cardtemp'
      },
      timeoutMs
    })
  ]);
  if (!itemsRes.ok) return { ok: false, stage: 'load_aux_items', error: itemsRes.error, ...(itemsRes.code ? { code: itemsRes.code } : {}) };
  if (!acctRes.ok) return { ok: false, stage: 'list_accounts', error: acctRes.error, ...(acctRes.code ? { code: acctRes.code } : {}) };
  const rawAux = Array.isArray(itemsRes.response?.data) ? itemsRes.response.data : (extractRowsAndTotal(itemsRes.response?.data).rows || []);
  const auxItems = rawAux.map(x => {
    const v = x?.values || x || {};
    const s = k => String(v[k]?.value ?? v[k]?.display ?? v[k] ?? '').trim();
    return {
      code: s('code'),
      name: s('name'),
      name2: s('name2'),
      pk_accassitem: s('pk_accassitem') || s('pk_entity') || s('id')
    };
  }).filter(x => x.pk_accassitem);

  const rawAcct = Array.isArray(acctRes.response?.data)
    ? acctRes.response.data
    : extractRowsAndTotal(acctRes.response?.data).rows;
  if (!Array.isArray(rawAcct)) {
    throw new Error('Malformed ListAccountQuickAssistAction.do response');
  }
  const accounts = rawAcct.map(r => normalizeMasterRow('account', r));
  return { ok: true, pkAccchart, auxItems, accounts };
}

// The settings tree lists multiple pages per application. A page code is not
// the code of its assigned template, and a group default is not a user binding.
function templateState({ nodeKey, application }) {
  const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
  const visible = el => el?.getClientRects().length;
  const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(visible);
  const doc = frame?.contentDocument;
  const key = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
  if (other || key !== nodeKey || !doc?.location.pathname.endsWith('/TemplateSetting/index.html')) {
    return { ok: false, reason: 'template_settings_required' };
  }
  const pages = [];
  for (const leaf of doc.querySelectorAll('.tree-area li.wui-tree-treenode-leaf')) {
    if (!visible(leaf)) continue;
    const parent = leaf.parentElement.closest('li')?.querySelector('.wui-tree-title')?.innerText.trim();
    if (parent?.replace(/^\S+\s+/, '') !== application) continue;
    const title = leaf.querySelector('.wui-tree-title').innerText.trim();
    pages.push({ pagecode: title.split(/\s+/)[0], title, selected: leaf.classList.contains('wui-tree-treenode-selected') });
  }
  const templates = [...doc.querySelectorAll('.nc-workbench-ownpage-right table.table-next-body tbody tr:not(.empty-table)')]
    .filter(visible).map(row => {
      const value = key => row.querySelector('td[colkey="' + key + '"]')?.innerText.trim();
      return { code: value('code'), name: value('name'), level: value('templateLevelMessage'),
        actions: [...row.querySelectorAll('td[colkey=opr] a')].filter(visible).map(a => a.innerText.trim()) };
    });
  return { ok: true, pages, templates, frames: root === document ? ['#mainiframe'] : ['#forwardFrame', '#mainiframe'] };
}

export async function templateList(page, { runUrl, nodeKey, application, pagecode }, ui) {
  await ensureNcCloudUrl(page, runUrl);
  const read = () => page.evaluate(templateState, { nodeKey, application });
  const current = await read();
  if (!current.ok) return current;
  const operate = steps => ui.runSteps({ runUrl, frames: current.frames, steps });
  const search = await operate([
    { do: 'fill', selector: '.tree-area input.wui-input-search', value: application },
    { do: 'click', selector: '.tree-area i.uf-search' }
  ]);
  if (!search.ok) return search;
  const deadline = Date.now() + 10000;
  let requested = false;
  do {
    const view = await read();
    if (!view.ok) return view;
    if (view.pages.length) {
      if (!pagecode) return { ok: true, application, pages: view.pages };
      const choices = view.pages.filter(p => p.pagecode === pagecode);
      if (choices.length !== 1) return { ok: false, reason: choices.length ? 'ambiguous_page' : 'page_not_found', pages: view.pages };
      const [choice] = choices;
      if (!choice.selected && !requested) {
        const select = await operate([{ do: 'click', selector: '.tree-area .wui-tree-title', text: choice.title }]);
        if (!select.ok) return select;
        requested = true;
      }
      const rows = view.templates;
      const fresh = current.pages.some(p => p.selected && p.pagecode === pagecode) ||
        rows.length !== current.templates.length || rows.some((row, i) => row.code !== current.templates[i]?.code);
      if (choice.selected && fresh && rows.length && rows.every(row => row.code && row.level)) {
        return { ok: true, application, pagecode, title: choice.title, templates: rows };
      }
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  return { ok: false, reason: requested ? 'template_list_unconfirmed' : 'application_not_confirmed' };
}

export async function configSnapshot(page, input = {}) {
  const kind = requiredText(input.kind, 'kind');
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 25000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  if (kind === 'workbench') {
    const wb = await workbenchCatalog(page, { runUrl: input.runUrl, target: input.target || 'top', timeoutMs });
    if (!wb.ok) return wb;
    const kw = typeof input.keyword === 'string' && input.keyword.trim() ? input.keyword.trim().toLowerCase() : '';
    const items = kw
      ? wb.items.filter(x => x.name.toLowerCase().includes(kw) || x.appcode.toLowerCase().includes(kw) || (x.pagecode || '').toLowerCase().includes(kw))
      : wb.items;
    return { ok: true, kind, count: items.length, total: wb.count, items };
  }

  if (kind === 'template') {
    const appcode = requiredText(input.appcode, 'appcode');
    const pagecode = requiredText(input.pagecode, 'pagecode');
    if (input.autoOpen !== false) {
      const opened = await openNode(page, { appcode, pagecode, requireAjax: true, runUrl: input.runUrl, timeoutMs });
      if (!opened.ok) return { ok: false, kind, stage: 'open_node', ...opened };
    }
    const target = input.autoOpen !== false ? 'frame' : (input.target || 'auto');

    // 1. Try React runtime props.meta.getMeta() directly inside the opened page (zero extra network call, exact effective meta).
    let rawMeta = await page.evaluate(({ appcode, pagecode }) => {
      const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
      const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
      const node = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
      const expected = appcode + '-' + pagecode;
      if (other || node && (node !== expected && !node.startsWith(expected + '-'))) return null;
      const doc = frame?.contentDocument || root;
      const candidates = [doc.querySelector('.nc-bill-list'), doc.querySelector('.nc-bill-card'), doc.querySelector('#app'), doc.body].filter(Boolean);
      for (const el of candidates) {
        const key = Object.keys(el).find(k => k.startsWith('__reactInternalInstance$') || k.startsWith('__reactFiber$'));
        if (!key) continue;
        let fiber = el[key];
        let depth = 0;
        while (fiber && depth < 80) {
          const metaApi = fiber.stateNode?.props?.meta;
          if (metaApi && typeof metaApi.getMeta === 'function') {
            try {
              const m = metaApi.getMeta();
              if (m && typeof m === 'object' && Object.keys(m).length) return m;
            } catch { /* ignore */ }
          }
          fiber = fiber.return;
          depth++;
        }
      }
      return null;
    }, { appcode, pagecode });
    let source = 'react_meta';

    // 2. Fallback to /nccloud/platform/templet/querypage.do if React meta wasn't exposed.
    if (!rawMeta) {
      const res = await evalAjax(page, {
        url: '/nccloud/platform/templet/querypage.do',
        method: 'POST',
        target,
        data: { appcode, pagecode },
        timeoutMs
      });
      if (res.ok && res.response?.data) {
        rawMeta = res.response.data;
        source = 'templet_querypage';
      } else {
        const res2 = await evalAjax(page, {
          url: '/nccloud/platform/template/getTemplatesOfPage.do',
          method: 'POST',
          target,
          data: { appcode, pagecode },
          timeoutMs
        });
        if (!res2.ok) {
          return { ok: false, kind, appcode, pagecode, error: res2.error || res.error || 'Unable to read page template' };
        }
        rawMeta = res2.response?.data;
        source = 'getTemplatesOfPage';
      }
    }

    const parsed = normalizeTemplateAreas(rawMeta);
    const full = { ok: true, kind, source, appcode, pagecode, ...parsed };
    if (input.select) {
      const selected = selectTemplateFields(parsed.areas, input.select);
      return {
        ...full,
        ok: selected.matched === selected.count,
        selectResult: selected
      };
    }
    return full;
  }

  if (kind === 'account_aux') {
    const live = await readAccountAuxLive(page, input, timeoutMs);
    if (!live.ok) return { ...live, kind };
    const base = {
      ok: true,
      kind,
      pkAccchart: live.pkAccchart,
      total: live.accounts.length,
      auxItems: live.auxItems,
      accounts: live.accounts
    };
    if (input.select) {
      const selected = selectAccountAux(live.accounts, live.auxItems, input.select);
      return { ...base, ok: selected.ok, selectResult: selected };
    }
    return base;
  }

  if (kind === 'sysinit') {
    if (input.autoOpen === true && input.appcode) {
      const opened = await openNode(page, { appcode: input.appcode, pagecode: input.pagecode, requireAjax: true, runUrl: input.runUrl, timeoutMs });
      if (!opened.ok) return { ok: false, kind, stage: 'open_node', ...opened };
    }
    const res = await evalAjax(page, {
      url: '/nccloud/fip/systempara/query.do',
      method: 'POST',
      target: input.target || 'auto',
      data: {
        ...(input.pkOrg ? { pk_org: input.pkOrg } : {}),
        ...(Array.isArray(input.initCodes) && input.initCodes.length ? { initcodes: input.initCodes } : {})
      },
      timeoutMs
    });
    if (!res.ok) return { ok: false, kind, error: res.error, ...(res.code ? { code: res.code } : {}) };
    const raw = res.response?.data;
    const rawList = Array.isArray(raw) ? raw : (extractRowsAndTotal(raw).rows || (raw && typeof raw === 'object' ? Object.entries(raw).map(([initcode, value]) => ({ initcode, value })) : []));
    const params = rawList.map(p => {
      const v = p?.values || p || {};
      const s = k => v[k]?.value ?? v[k]?.display ?? v[k];
      return {
        initcode: String(s('initcode') || s('code') || '').trim(),
        initname: String(s('initname') || s('name') || '').trim(),
        value: s('value') ?? null
      };
    }).filter(p => p.initcode);
    const base = { ok: true, kind, pkOrg: input.pkOrg || null, count: params.length, params };
    if (input.select) {
      const expected = input.select.expected || {};
      const fields = input.select.codes.map(code => {
        const matches = params.filter(p => p.initcode === code);
        if (matches.length !== 1) return { initcode: code, status: matches.length ? 'ambiguous' : 'missing', count: matches.length };
        const row = matches[0];
        const hasExp = Object.hasOwn(expected, code);
        const ok = !hasExp || String(row.value) === String(expected[code]);
        return { ...row, status: ok ? 'ok' : 'different', ...(hasExp ? { expected: expected[code] } : {}) };
      });
      return { ...base, ok: fields.every(f => f.status === 'ok'), selectResult: { count: fields.length, matched: fields.filter(f => f.status === 'ok').length, params: fields } };
    }
    return base;
  }

  if (kind === 'userdef') {
    const mode = input.mode || (input.pkDefdoclist ? 'defdoc' : 'defdoc_list');
    if (mode === 'tree') {
      const res = await evalAjax(page, {
        url: '/nccloud/uapbd/userdefitem/userderitemLoadTreeData.do',
        method: 'POST',
        target: input.target || 'auto',
        data: { nodeType: input.nodeType || 'GLOBE_NODE' },
        timeoutMs
      });
      if (!res.ok) return { ok: false, kind, mode, error: res.error };
      const raw = res.response?.data;
      const items = Array.isArray(raw) ? raw : [];
      return { ok: true, kind, mode, count: items.length, items };
    }
    const masterRes = await masterQuery(page, {
      archive: mode === 'defdoc' ? 'defdoc' : 'defdoc_list',
      pkDefdoclist: input.pkDefdoclist,
      pkOrg: input.pkOrg,
      enablestate: input.enablestate,
      includeDisabled: input.includeDisabled,
      keyword: input.keyword,
      codes: input.codes,
      autoOpen: input.autoOpen,
      runUrl: input.runUrl,
      maxReturnRows: 200,
      timeoutMs
    });
    return { ...masterRes, kind, mode };
  }

  if (kind === 'master') {
    const archive = requiredText(input.archive, 'archive');
    const masterRes = await masterQuery(page, {
      ...input,
      archive,
      maxReturnRows: input.maxReturnRows || 200
    });
    if (!masterRes.ok || !input.select) return { ...masterRes, kind };
    const rows = masterRes.rows || [];
    const expected = input.select.expected || {};
    const checked = input.select.codes.map(code => {
      const matches = rows.filter(r => String(r.code || '').trim().toLowerCase() === code.trim().toLowerCase());
      if (matches.length !== 1) return { code, status: matches.length ? 'ambiguous' : 'missing', count: matches.length };
      const row = matches[0];
      const differences = Object.keys(expected).filter(k => String(row[k] ?? '') !== String(expected[k]));
      return { code, status: differences.length ? 'different' : 'ok', differences, record: row };
    });
    return {
      ...masterRes,
      kind,
      ok: checked.every(x => x.status === 'ok'),
      selectResult: { count: checked.length, matched: checked.filter(x => x.status === 'ok').length, items: checked }
    };
  }

  throw new Error(`Unsupported ncc_config snapshot kind: ${kind}`);
}

export async function configPreviewBatch(page, input = {}) {
  const changes = input.changes;
  if (!Array.isArray(changes) || !changes.length) throw new Error('changes must be a non-empty array');
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 25000;
  await ensureNcCloudUrl(page, input.runUrl, timeoutMs);

  // Share one live read per (kind, scope) across the whole batch (Codex PR #57/#58 pattern).
  const accountCache = new Map();
  const defdocCache = new Map();
  const inoutCache = new Map();
  const results = [];

  for (const c of changes) {
    if (c.kind === 'account_aux') {
      if (!accountCache.has(c.pkAccchart)) {
        const live = await readAccountAuxLive(page, {
          pkAccchart: c.pkAccchart,
          autoOpen: input.autoOpen !== false,
          runUrl: input.runUrl
        }, timeoutMs);
        if (!live.ok) return { ok: false, stage: 'preflight', error: live.error, detail: live };
        accountCache.set(c.pkAccchart, live);
      }
      const live = accountCache.get(c.pkAccchart);
      const key = `account_aux/${c.pkAccchart}/${c.accountCode}/${c.auxCode}`;
      const matches = live.accounts.filter(a => a.code === c.accountCode);
      if (matches.length !== 1) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: matches.length ? 'ambiguous_account' : 'account_missing' });
        continue;
      }
      const acct = matches[0];
      // Guard against the NC Cloud pk_account vs pk_accasoa 1-char-difference trap.
      if (acct.pk_accasoa !== c.pkAccasoa || (acct.pk_account && acct.pk_account === c.pkAccasoa)) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: 'pk_accasoa_mismatch', observedPkAccasoa: acct.pk_accasoa });
        continue;
      }
      const auxItem = live.auxItems.find(x => x.pk_accassitem === c.auxPk && x.code === c.auxCode);
      if (!auxItem) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: 'aux_item_mismatch' });
        continue;
      }
      const existing = (acct.accass || []).find(a => a.pk_entity === c.auxPk);
      const observedBefore = { attached: Boolean(existing), isempty: existing ? Boolean(existing.isempty) : null };
      const beforeMatch = observedBefore.attached === c.before.attached &&
        (c.before.isempty === undefined || observedBefore.isempty === c.before.isempty);
      if (!beforeMatch) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: 'before_mismatch', expectedBefore: c.before, observedBefore });
        continue;
      }
      const alreadyDesired = observedBefore.attached && observedBefore.isempty === c.value.isempty;
      results.push({
        key,
        kind: c.kind,
        status: alreadyDesired ? 'unchanged' : 'changed',
        before: observedBefore,
        after: { attached: true, isempty: c.value.isempty },
        auxName: auxItem.name
      });
    } else if (c.kind === 'defdoc') {
      const scope = `${c.pkDefdoclist}::${c.pkOrg || ''}`;
      if (!defdocCache.has(scope)) {
        const res = await masterQuery(page, {
          archive: 'defdoc',
          pkDefdoclist: c.pkDefdoclist,
          pkOrg: c.pkOrg,
          autoOpen: input.autoOpen !== false,
          runUrl: input.runUrl,
          maxReturnRows: 200,
          timeoutMs
        });
        if (!res.ok) return { ok: false, stage: 'preflight', error: res.error || res.reason, detail: res };
        defdocCache.set(scope, res.rows || []);
      }
      const rows = defdocCache.get(scope);
      const key = `defdoc/${c.pkDefdoclist}/${c.code}`;
      const matches = rows.filter(r => String(r.code || '').toLowerCase() === c.code.toLowerCase());
      if (matches.length > 1) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: 'ambiguous_defdoc' });
        continue;
      }
      const existing = matches[0] || null;
      const observedBefore = existing ? { code: existing.code, name: existing.name, enablestate: existing.enablestate } : null;
      if (c.before === null && existing !== null) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: 'already_exists', observedBefore });
        continue;
      }
      if (c.before !== null && (!existing || existing.name !== c.before.name)) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: 'before_mismatch', expectedBefore: c.before, observedBefore });
        continue;
      }
      const unchanged = Boolean(existing && existing.name === c.value.name);
      results.push({ key, kind: c.kind, status: unchanged ? 'unchanged' : 'changed', before: observedBefore, after: c.value });
    } else if (c.kind === 'inoutbusiclass_assign') {
      const scope = c.pkOrg;
      if (!inoutCache.has(scope)) {
        const res = await masterQuery(page, {
          archive: 'inoutbusiclass',
          pkOrg: c.pkOrg,
          autoOpen: input.autoOpen !== false,
          runUrl: input.runUrl,
          maxReturnRows: 200,
          timeoutMs
        });
        if (!res.ok) return { ok: false, stage: 'preflight', error: res.error || res.reason, detail: res };
        inoutCache.set(scope, res.rows || []);
      }
      const rows = inoutCache.get(scope);
      const key = `inoutbusiclass_assign/${c.pkOrg}/${c.code}`;
      const assigned = rows.some(r => r.id === c.pkInoutbusiclass || r.code === c.code);
      if (assigned !== c.before.assigned) {
        results.push({ key, kind: c.kind, status: 'conflict', reason: 'before_mismatch', expectedBefore: c.before, observedBefore: { assigned } });
        continue;
      }
      const wantAssigned = c.action === 'assign';
      results.push({
        key,
        kind: c.kind,
        status: assigned === wantAssigned ? 'unchanged' : 'changed',
        before: { assigned },
        after: { assigned: wantAssigned }
      });
    } else {
      throw new Error(`Unsupported ncc_config change kind: ${c.kind}`);
    }
  }

  return {
    ok: results.every(r => r.status !== 'conflict'),
    summary: {
      total: results.length,
      changed: results.filter(r => r.status === 'changed').length,
      unchanged: results.filter(r => r.status === 'unchanged').length,
      conflict: results.filter(r => r.status === 'conflict').length
    },
    results
  };
}

export async function configApplyAccountAuxGroup(page, input = {}) {
  const { pkAccchart, auxItem, items, runUrl } = input;
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : 30000;
  if (!Array.isArray(items) || !items.length) throw new Error('items is required');

  const opened = await openNode(page, {
    appcode: '10140ACCO',
    pagecode: '10140ACCO_main',
    requireAjax: true,
    runUrl,
    timeoutMs
  });
  if (!opened.ok) return { ok: false, stage: 'open_node', ...opened };

  // Single batched SaveQuickAssistAction.do call for all compatible accounts (Codex PR #57/#58 pattern: saveRequests = 1).
  const payload = {
    items: [{
      pk_accassitem: auxItem.pk_accassitem,
      code: auxItem.code,
      name: auxItem.name,
      islast: Boolean(auxItem.islast),
      isnull: Boolean(auxItem.isempty),
      print: Boolean(auxItem.print),
      direction: Boolean(auxItem.direction),
      numberindex: Number.isInteger(auxItem.numberindex) ? auxItem.numberindex : 1
    }],
    pk_accasoa: items.map(x => x.pkAccasoa),
    pk_chart: pkAccchart
  };

  const saved = await evalAjax(page, {
    url: '/nccloud/uapbd/account/SaveQuickAssistAction.do',
    method: 'POST',
    target: 'frame',
    data: payload,
    timeoutMs
  });
  if (!saved.ok) {
    return { ok: false, stage: 'save', saves: 1, error: saved.error, ...(saved.code ? { code: saved.code } : {}) };
  }

  // Independent readback right after save.
  const verify = await readAccountAuxLive(page, { pkAccchart, autoOpen: false, target: 'frame', runUrl }, timeoutMs);
  if (!verify.ok) {
    return { ok: false, stage: 'readback', saves: 1, error: verify.error };
  }
  const byPk = new Map(verify.accounts.map(a => [a.pk_accasoa, a]));
  const verifiedItems = items.map(item => {
    const acct = byPk.get(item.pkAccasoa);
    const aux = (acct?.accass || []).find(a => a.pk_entity === auxItem.pk_accassitem);
    const matched = Boolean(aux && Boolean(aux.isempty) === Boolean(auxItem.isempty));
    return {
      accountCode: item.accountCode,
      pkAccasoa: item.pkAccasoa,
      verified: matched,
      observed: aux ? { attached: true, isempty: Boolean(aux.isempty) } : { attached: false, isempty: null }
    };
  });

  return {
    ok: verifiedItems.every(v => v.verified),
    saves: 1,
    pkAccchart,
    auxCode: auxItem.code,
    verifiedItems,
    snapshot: {
      ok: true,
      kind: 'account_aux',
      pkAccchart: verify.pkAccchart,
      total: verify.accounts.length,
      auxItems: verify.auxItems,
      accounts: verify.accounts
    }
  };
}
