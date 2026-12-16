'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');

const MAX_HISTORY = 10;

function safeSegment(value, fallback = 'default') {
  const cleaned = String(value || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || fallback).slice(0, 120);
}

function hostFromUrl(rawUrl) {
  try { return new URL(rawUrl).host.toLowerCase(); } catch { return ''; }
}

function baselineRoot(dataDir, host) {
  return path.join(dataDir, 'ncc-baselines', safeSegment(host, 'unknown-host'));
}

function sha256Json(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function summarizeSnapshot(kind, data) {
  if (!data || typeof data !== 'object') return {};
  if (kind === 'workbench') return { count: data.count ?? data.items?.length ?? 0 };
  if (kind === 'template') {
    return {
      appcode: data.appcode,
      pagecode: data.pagecode,
      oid: data.oid || null,
      areas: Array.isArray(data.areas) ? data.areas.length : 0,
      fieldCount: data.fieldCount ?? 0
    };
  }
  if (kind === 'account_aux') {
    return {
      pkAccchart: data.pkAccchart,
      accountCount: data.total ?? data.accounts?.length ?? 0,
      auxItemCount: data.auxItems?.length ?? 0
    };
  }
  if (kind === 'sysinit') return { count: data.count ?? data.params?.length ?? 0 };
  if (kind === 'userdef') return { mode: data.mode, count: data.count ?? data.items?.length ?? 0 };
  if (kind === 'master') return { archive: data.archive, total: data.total ?? data.rows?.length ?? 0 };
  return {};
}

function readJsonIfExists(file) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJsonAtomic(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function saveBaseline(dataDir, { host, kind, scopeKey, data, runId, observationId }) {
  const safeHost = safeSegment(host, 'unknown-host');
  const safeKind = safeSegment(kind, 'misc');
  const safeScope = safeSegment(scopeKey, 'default');
  const root = path.join(dataDir, 'ncc-baselines', safeHost);
  const kindDir = path.join(root, safeKind);
  const currentFile = path.join(kindDir, `${safeScope}.json`);
  const historyDir = path.join(kindDir, 'history');
  const observedAt = new Date().toISOString();
  const sha256 = sha256Json(data);
  const envelope = {
    schema: 'ncc.baseline.v1',
    host: String(host || safeHost).toLowerCase(),
    kind: safeKind,
    scopeKey: String(scopeKey || safeScope),
    observedAt,
    sha256,
    ...(runId ? { runId } : {}),
    ...(observationId ? { observationId } : {}),
    summary: summarizeSnapshot(safeKind, data),
    data
  };

  let previousArchived = null;
  const existing = readJsonIfExists(currentFile);
  if (existing && existing.sha256 !== sha256) {
    fs.mkdirSync(historyDir, { recursive: true });
    const stamp = String(existing.observedAt || observedAt).replace(/[:.]/g, '-');
    previousArchived = path.join(historyDir, `${safeScope}.${stamp}.json`);
    if (!fs.existsSync(previousArchived)) {
      writeJsonAtomic(previousArchived, existing);
    }
    const historyFiles = fs.readdirSync(historyDir)
      .filter(name => name.startsWith(`${safeScope}.`) && name.endsWith('.json'))
      .sort();
    while (historyFiles.length > MAX_HISTORY) {
      const oldest = historyFiles.shift();
      fs.rmSync(path.join(historyDir, oldest), { force: true });
    }
  }

  writeJsonAtomic(currentFile, envelope);

  const manifestFile = path.join(root, 'manifest.json');
  const manifest = readJsonIfExists(manifestFile) || {
    schema: 'ncc.baseline.manifest.v1',
    host: envelope.host,
    updatedAt: observedAt,
    entries: {}
  };
  const entryKey = `${safeKind}/${safeScope}`;
  manifest.host = envelope.host;
  manifest.updatedAt = observedAt;
  manifest.entries[entryKey] = {
    kind: safeKind,
    scopeKey: envelope.scopeKey,
    file: path.relative(root, currentFile).replace(/\\/g, '/'),
    sha256,
    observedAt,
    ...(runId ? { runId } : {}),
    ...(observationId ? { observationId } : {}),
    summary: envelope.summary
  };
  writeJsonAtomic(manifestFile, manifest);

  return {
    saved: true,
    host: envelope.host,
    kind: safeKind,
    scopeKey: envelope.scopeKey,
    path: currentFile,
    sha256,
    observedAt,
    changed: !existing || existing.sha256 !== sha256,
    ...(previousArchived ? { previousArchived } : {})
  };
}

function listHosts(dataDir) {
  const dir = path.join(dataDir, 'ncc-baselines');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => {
      const manifest = readJsonIfExists(path.join(dir, d.name, 'manifest.json'));
      return {
        dir: d.name,
        host: manifest?.host || d.name,
        updatedAt: manifest?.updatedAt || null,
        entryCount: manifest?.entries ? Object.keys(manifest.entries).length : 0
      };
    });
}

function extractRecords(kind, data) {
  if (!data || typeof data !== 'object') return [];
  if (kind === 'workbench') return Array.isArray(data.items) ? data.items : [];
  if (kind === 'template') {
    const out = [];
    for (const area of data.areas || []) {
      for (const field of area.fields || []) {
        out.push({ area: area.code, ...field });
      }
    }
    return out;
  }
  if (kind === 'account_aux') return Array.isArray(data.accounts) ? data.accounts : [];
  if (kind === 'sysinit') return Array.isArray(data.params) ? data.params : [];
  if (kind === 'userdef') return Array.isArray(data.items) ? data.items : (Array.isArray(data.rows) ? data.rows : []);
  if (kind === 'master') return Array.isArray(data.rows) ? data.rows : [];
  return [];
}

function recordKey(kind, row) {
  if (!row || typeof row !== 'object') return '';
  if (kind === 'workbench') return `${row.appcode || ''}|${row.pagecode || ''}`;
  if (kind === 'template') return `${row.area || ''}/${row.code || ''}`;
  if (kind === 'account_aux') return String(row.code || row.pk_accasoa || '');
  if (kind === 'sysinit') return String(row.initcode || row.code || '');
  return String(row.code || row.id || row.pk || row.name || '');
}

function filterRecords(records, { keyword, codes, maxRows = 50 }) {
  let out = records;
  if (Array.isArray(codes) && codes.length) {
    const want = new Set(codes.map(c => String(c).trim().toLowerCase()).filter(Boolean));
    out = out.filter(r => {
      const candidates = [r.code, r.appcode, r.initcode, r.pk_accasoa, r.id]
        .filter(Boolean).map(v => String(v).trim().toLowerCase());
      return candidates.some(v => want.has(v));
    });
  }
  if (typeof keyword === 'string' && keyword.trim()) {
    const kw = keyword.trim().toLowerCase();
    out = out.filter(r => JSON.stringify(r).toLowerCase().includes(kw));
  }
  const limit = Number.isInteger(maxRows) && maxRows > 0 ? Math.min(maxRows, 500) : 50;
  return {
    totalRecords: records.length,
    matchedCount: out.length,
    truncated: out.length > limit,
    records: out.slice(0, limit)
  };
}

function resolveBaselineFile(dataDir, host, kind, scopeKey) {
  const root = baselineRoot(dataDir, host);
  const safeKind = safeSegment(kind, 'misc');
  const kindDir = path.join(root, safeKind);
  if (scopeKey) {
    const file = path.join(kindDir, `${safeSegment(scopeKey)}.json`);
    return fs.existsSync(file) ? { file, scopeKey: safeSegment(scopeKey) } : null;
  }
  if (!fs.existsSync(kindDir)) return null;
  const files = fs.readdirSync(kindDir).filter(f => f.endsWith('.json')).sort();
  if (files.length === 1) {
    return { file: path.join(kindDir, files[0]), scopeKey: files[0].slice(0, -5) };
  }
  if (files.length > 1) {
    return { ambiguous: files.map(f => f.slice(0, -5)) };
  }
  return null;
}

function readBaseline(dataDir, { host, kind = 'manifest', scopeKey, keyword, codes, maxRows = 50, maxAgeMinutes } = {}) {
  const root = baselineRoot(dataDir, host);
  const manifestFile = path.join(root, 'manifest.json');
  const manifest = readJsonIfExists(manifestFile);

  if (kind === 'manifest') {
    if (!manifest) {
      return { found: false, host: String(host || ''), entries: [], availableHosts: listHosts(dataDir) };
    }
    const now = Date.now();
    const entries = Object.values(manifest.entries || {}).map(e => {
      const ageMinutes = e.observedAt ? Math.round((now - Date.parse(e.observedAt)) / 60000) : null;
      return {
        ...e,
        ageMinutes,
        ...(maxAgeMinutes !== undefined && ageMinutes !== null ? { stale: ageMinutes > maxAgeMinutes } : {})
      };
    });
    return {
      found: true,
      host: manifest.host,
      updatedAt: manifest.updatedAt,
      entryCount: entries.length,
      entries
    };
  }

  const resolved = resolveBaselineFile(dataDir, host, kind, scopeKey);
  if (!resolved) {
    return {
      found: false,
      host: String(host || ''),
      kind,
      ...(scopeKey ? { scopeKey } : {}),
      availableEntries: manifest ? Object.keys(manifest.entries || {}) : []
    };
  }
  if (resolved.ambiguous) {
    return {
      found: false,
      reason: 'ambiguous_scope',
      host: String(host || ''),
      kind,
      availableScopes: resolved.ambiguous
    };
  }
  const envelope = readJsonIfExists(resolved.file);
  if (!envelope) return { found: false, host: String(host || ''), kind, scopeKey: resolved.scopeKey };
  const ageMinutes = envelope.observedAt ? Math.round((Date.now() - Date.parse(envelope.observedAt)) / 60000) : null;
  const stale = maxAgeMinutes !== undefined && ageMinutes !== null ? ageMinutes > maxAgeMinutes : false;
  const allRecords = extractRecords(envelope.kind, envelope.data);
  const filtered = filterRecords(allRecords, { keyword, codes, maxRows });
  return {
    found: true,
    host: envelope.host,
    kind: envelope.kind,
    scopeKey: envelope.scopeKey,
    path: resolved.file,
    observedAt: envelope.observedAt,
    ageMinutes,
    stale,
    sha256: envelope.sha256,
    summary: envelope.summary,
    ...(envelope.kind === 'template' ? {
      oid: envelope.data?.oid || null,
      queryAreaCode: envelope.data?.queryAreaCode || null,
      tableAreaCode: envelope.data?.tableAreaCode || null
    } : {}),
    ...(envelope.kind === 'account_aux' ? {
      auxItemsCount: envelope.data?.auxItems?.length || 0,
      auxItems: Array.isArray(envelope.data?.auxItems) ? envelope.data.auxItems.slice(0, 50) : []
    } : {}),
    ...filtered
  };
}

function diffBaseline(dataDir, { host, kind, scopeKey, allowedKeys } = {}) {
  const resolved = resolveBaselineFile(dataDir, host, kind, scopeKey);
  if (!resolved || resolved.ambiguous) {
    return {
      ok: false,
      reason: resolved?.ambiguous ? 'ambiguous_scope' : 'baseline_not_found',
      ...(resolved?.ambiguous ? { availableScopes: resolved.ambiguous } : {})
    };
  }
  const current = readJsonIfExists(resolved.file);
  const historyDir = path.join(path.dirname(resolved.file), 'history');
  let previous = null;
  let previousFile = null;
  if (fs.existsSync(historyDir)) {
    const hist = fs.readdirSync(historyDir)
      .filter(name => name.startsWith(`${resolved.scopeKey}.`) && name.endsWith('.json'))
      .sort();
    if (hist.length) {
      previousFile = path.join(historyDir, hist[hist.length - 1]);
      previous = readJsonIfExists(previousFile);
    }
  }
  if (!previous) {
    return {
      ok: true,
      hasPrevious: false,
      host: current.host,
      kind: current.kind,
      scopeKey: current.scopeKey,
      currentSha256: current.sha256,
      currentObservedAt: current.observedAt,
      added: [],
      removed: [],
      changed: [],
      outOfScope: []
    };
  }

  const prevMap = new Map(extractRecords(current.kind, previous.data).map(r => [recordKey(current.kind, r), r]));
  const currMap = new Map(extractRecords(current.kind, current.data).map(r => [recordKey(current.kind, r), r]));
  const added = [];
  const removed = [];
  const changed = [];

  for (const [k, row] of currMap.entries()) {
    if (!prevMap.has(k)) {
      added.push({ key: k, after: row });
    } else if (!equal(prevMap.get(k), row)) {
      changed.push({ key: k, before: prevMap.get(k), after: row });
    }
  }
  for (const [k, row] of prevMap.entries()) {
    if (!currMap.has(k)) removed.push({ key: k, before: row });
  }

  const touched = [...added.map(x => x.key), ...removed.map(x => x.key), ...changed.map(x => x.key)];
  let outOfScope = [];
  if (Array.isArray(allowedKeys)) {
    const allowed = new Set(allowedKeys.map(k => String(k).trim()));
    outOfScope = touched.filter(k => !allowed.has(k));
  }

  return {
    ok: outOfScope.length === 0,
    hasPrevious: true,
    host: current.host,
    kind: current.kind,
    scopeKey: current.scopeKey,
    previousObservedAt: previous.observedAt,
    previousSha256: previous.sha256,
    currentObservedAt: current.observedAt,
    currentSha256: current.sha256,
    identical: previous.sha256 === current.sha256,
    addedCount: added.length,
    removedCount: removed.length,
    changedCount: changed.length,
    added: added.slice(0, 50),
    removed: removed.slice(0, 50),
    changed: changed.slice(0, 50),
    outOfScope
  };
}

function planFromBaseline(dataDir, { host, changes = [], maxAgeMinutes = 1440 } = {}) {
  const results = [];
  const staleScopes = new Set();
  for (const c of changes) {
    if (c.kind === 'account_aux') {
      const snap = readBaseline(dataDir, { host, kind: 'account_aux', scopeKey: c.pkAccchart, maxRows: 500, maxAgeMinutes });
      if (!snap.found) {
        results.push({ kind: c.kind, accountCode: c.accountCode, status: 'baseline_missing', scopeKey: c.pkAccchart });
        continue;
      }
      if (snap.stale) staleScopes.add(`account_aux/${c.pkAccchart}`);
      const env = readJsonIfExists(snap.path);
      const accounts = env?.data?.accounts || [];
      const auxItems = env?.data?.auxItems || [];
      const matches = accounts.filter(a => a.code === c.accountCode);
      if (matches.length !== 1) {
        results.push({ kind: c.kind, accountCode: c.accountCode, status: matches.length ? 'ambiguous' : 'missing', count: matches.length });
        continue;
      }
      const acct = matches[0];
      const auxItem = auxItems.find(x => (c.auxPk && x.pk_accassitem === c.auxPk) || (c.auxCode && x.code === c.auxCode));
      if (!auxItem) {
        results.push({ kind: c.kind, accountCode: c.accountCode, status: 'aux_item_missing', auxCode: c.auxCode, auxPk: c.auxPk });
        continue;
      }
      const attachedRow = (acct.accass || []).find(a => a.pk_entity === auxItem.pk_accassitem);
      const currentBefore = {
        attached: Boolean(attachedRow),
        isempty: attachedRow ? Boolean(attachedRow.isempty) : null
      };
      const desiredIsempty = Boolean(c.value?.isempty);
      const unchanged = currentBefore.attached && currentBefore.isempty === desiredIsempty;
      results.push({
        kind: c.kind,
        status: unchanged ? 'unchanged' : 'ready',
        change: {
          kind: 'account_aux',
          pkAccchart: c.pkAccchart,
          accountCode: acct.code,
          pkAccasoa: acct.pk_accasoa,
          auxCode: auxItem.code,
          auxPk: auxItem.pk_accassitem,
          auxName: auxItem.name,
          before: currentBefore,
          value: {
            isempty: desiredIsempty,
            islast: Boolean(c.value?.islast ?? false),
            print: Boolean(c.value?.print ?? false),
            direction: Boolean(c.value?.direction ?? false),
            numberindex: Number.isInteger(c.value?.numberindex) ? c.value.numberindex : 1
          }
        }
      });
    } else if (c.kind === 'defdoc') {
      const scope = c.pkOrg ? `${c.pkDefdoclist}__${c.pkOrg}` : c.pkDefdoclist;
      const snap = readBaseline(dataDir, { host, kind: 'userdef', scopeKey: scope, maxRows: 500, maxAgeMinutes });
      if (!snap.found) {
        results.push({ kind: c.kind, code: c.code, status: 'baseline_missing', scopeKey: scope });
        continue;
      }
      if (snap.stale) staleScopes.add(`userdef/${scope}`);
      const env = readJsonIfExists(snap.path);
      const rows = extractRecords('userdef', env?.data);
      const existing = rows.find(r => String(r.code || '').toLowerCase() === String(c.code || '').toLowerCase());
      const unchanged = Boolean(existing && existing.name === c.value?.name);
      results.push({
        kind: c.kind,
        status: unchanged ? 'unchanged' : 'ready',
        change: {
          kind: 'defdoc',
          pkDefdoclist: c.pkDefdoclist,
          ...(c.pkOrg ? { pkOrg: c.pkOrg } : {}),
          code: c.code,
          before: existing ? { code: existing.code, name: existing.name, enablestate: existing.enablestate } : null,
          value: c.value
        }
      });
    } else {
      results.push({ kind: c.kind, status: 'unsupported_offline_kind' });
    }
  }
  const readyChanges = results.filter(r => r.status === 'ready').map(r => r.change);
  return {
    ok: results.every(r => r.status === 'ready' || r.status === 'unchanged'),
    host,
    staleScopes: [...staleScopes],
    summary: {
      total: results.length,
      ready: readyChanges.length,
      unchanged: results.filter(r => r.status === 'unchanged').length,
      issues: results.filter(r => r.status !== 'ready' && r.status !== 'unchanged').length
    },
    results,
    changes: readyChanges
  };
}

module.exports = {
  safeSegment,
  hostFromUrl,
  baselineRoot,
  saveBaseline,
  readBaseline,
  diffBaseline,
  planFromBaseline,
  listHosts
};
