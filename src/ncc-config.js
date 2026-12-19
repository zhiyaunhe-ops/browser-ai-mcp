'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { z } = require('zod');
const { runNccOperation, MASTER_ARCHIVE_NAMES } = require('./ncc-core');
const { hostFromUrl, saveBaseline, readBaseline, diffBaseline } = require('./ncc-baseline');

const nccConfigScriptPath = path.join(__dirname, '..', 'scripts', 'ncc-config.mjs');

const id = z.string().trim().min(1);
const requestKey = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);

const accountAuxChange = z.object({
  kind: z.literal('account_aux'),
  pkAccchart: id,
  accountCode: id,
  pkAccasoa: id,
  auxCode: id,
  auxPk: id,
  auxName: id.optional(),
  before: z.object({
    attached: z.boolean(),
    isempty: z.boolean().nullable().optional()
  }).strict(),
  value: z.object({
    isempty: z.boolean(),
    islast: z.boolean().default(false),
    print: z.boolean().default(false),
    direction: z.boolean().default(false),
    numberindex: z.number().int().min(1).max(20).default(1)
  }).strict()
}).strict();

const defdocChange = z.object({
  kind: z.literal('defdoc'),
  pkDefdoclist: id,
  pkOrg: id.optional(),
  code: id,
  before: z.object({
    code: id,
    name: id,
    enablestate: z.string().optional()
  }).strict().nullable(),
  value: z.object({
    code: id,
    name: id,
    shortname: z.string().optional(),
    memo: z.string().optional(),
    enablestate: z.string().optional()
  }).strict()
}).strict();

const inoutAssignChange = z.object({
  kind: z.literal('inoutbusiclass_assign'),
  pkOrg: id,
  code: id,
  pkInoutbusiclass: id,
  action: z.enum(['assign', 'unassign']),
  before: z.object({ assigned: z.boolean() }).strict(),
  value: z.object({ assigned: z.boolean() }).strict()
}).strict();

const changeItem = z.preprocess(raw => {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.kind === 'account_aux' && raw.pk_accasoa && !raw.pkAccasoa) {
    const { pk_accasoa, ...rest } = raw;
    return { ...rest, pkAccasoa: pk_accasoa };
  }
  return raw;
}, z.discriminatedUnion('kind', [accountAuxChange, defdocChange, inoutAssignChange]));

function changeKey(c) {
  if (c.kind === 'account_aux') return `account_aux/${c.pkAccchart}/${c.accountCode}/${c.auxCode}`;
  if (c.kind === 'defdoc') return `defdoc/${c.pkDefdoclist}/${c.code}`;
  return `inoutbusiclass_assign/${c.pkOrg}/${c.code}`;
}

function check(condition, message, code = 'CONFIG_CONFLICT') {
  if (!condition) throw Object.assign(new Error(message), { code });
}

function isReadonlyHost(host) {
  const raw = process.env.BROWSER_AI_NCC_READONLY_HOSTS || '';
  if (!raw.trim()) return false;
  const blocked = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return blocked.includes(String(host || '').toLowerCase());
}

function scopeKeyForSnapshot(input) {
  if (input.kind === 'workbench') return 'workbench';
  if (input.kind === 'template') return `${input.appcode}__${input.pagecode}`;
  if (input.kind === 'account_aux') return input.pkAccchart;
  if (input.kind === 'sysinit') return input.pkOrg || 'global';
  if (input.kind === 'userdef') {
    if (input.pkDefdoclist) return input.pkOrg ? `${input.pkDefdoclist}__${input.pkOrg}` : input.pkDefdoclist;
    return input.mode || 'defdoc_list';
  }
  if (input.kind === 'master') {
    const parts = [input.archive, input.pkOrg, input.pkAccchart, input.pkDefdoclist].filter(Boolean);
    return parts.join('__');
  }
  return 'default';
}

function compactSnapshotResult(input, raw) {
  if (!raw || typeof raw !== 'object') return raw;
  const maxItems = Number.isInteger(input.maxReturnItems) && input.maxReturnItems > 0
    ? Math.min(input.maxReturnItems, 200) : 50;
  // When select is provided, return the targeted comparison directly without dumping hundreds of rows into context.
  if (input.select && raw.selectResult) {
    const out = {
      ok: raw.ok,
      kind: raw.kind,
      ...(raw.source ? { source: raw.source } : {}),
      ...(raw.appcode ? { appcode: raw.appcode, pagecode: raw.pagecode } : {}),
      ...(raw.oid ? { oid: raw.oid, queryAreaCode: raw.queryAreaCode, tableAreaCode: raw.tableAreaCode } : {}),
      ...(raw.pkAccchart ? { pkAccchart: raw.pkAccchart, total: raw.total } : {}),
      ...(raw.archive ? { archive: raw.archive, total: raw.total } : {}),
      selectResult: raw.selectResult
    };
    return out;
  }
  if (raw.kind === 'workbench' && Array.isArray(raw.items) && raw.items.length > maxItems) {
    return { ...raw, truncated: true, returnedCount: maxItems, items: raw.items.slice(0, maxItems) };
  }
  if (raw.kind === 'account_aux' && Array.isArray(raw.accounts) && raw.accounts.length > maxItems) {
    return {
      ...raw,
      truncated: true,
      returnedAccounts: maxItems,
      auxItemsCount: raw.auxItems?.length ?? 0,
      auxItems: (raw.auxItems || []).slice(0, 50),
      accounts: raw.accounts.slice(0, maxItems)
    };
  }
  if (raw.kind === 'template' && Array.isArray(raw.areas)) {
    const fieldLimit = Number.isInteger(input.maxReturnItems) ? maxItems : 25;
    return {
      ...raw,
      areas: raw.areas.map(a => a.fields.length > fieldLimit
        ? { ...a, truncated: true, returnedFields: fieldLimit, fields: a.fields.slice(0, fieldLimit) }
        : a)
    };
  }
  return raw;
}

function groupAccountAux(changes, previewResults) {
  const groups = new Map();
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const p = previewResults[i];
    if (p.status === 'unchanged') continue;
    const gKey = JSON.stringify([
      c.pkAccchart,
      c.auxPk,
      c.auxCode,
      Boolean(c.value.isempty),
      Boolean(c.value.islast),
      Boolean(c.value.print),
      Boolean(c.value.direction),
      c.value.numberindex
    ]);
    if (!groups.has(gKey)) {
      groups.set(gKey, {
        pkAccchart: c.pkAccchart,
        auxItem: {
          pk_accassitem: c.auxPk,
          code: c.auxCode,
          name: c.auxName || p.auxName || c.auxCode,
          isempty: c.value.isempty,
          islast: c.value.islast,
          print: c.value.print,
          direction: c.value.direction,
          numberindex: c.value.numberindex
        },
        entries: []
      });
    }
    groups.get(gKey).entries.push({ index: i, change: c, key: p.key });
  }
  return [...groups.values()];
}

function registerNccConfig(operations, service) {
  function add(name, description, shape, method) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
  }

  add('ncc_template_list',
    '模板设置页按应用全名搜索菜单树。省略 pagecode 列页面；指定唯一页面编码后点击并读取可见模板编码、名称、级次和操作。集团默认不代表用户实际分配。',
    { runId: id, requestId: id, pageLabel: id.optional(), nodeKey: id, application: id, pagecode: id.optional() },
    ({ runId, requestId, pageLabel, ...input }) => runNccOperation(service, { runId, requestId, pageLabel },
      'ncc_template_list', 'templateList', 'execute', input, nccConfigScriptPath));

  add('ncc_config_snapshot',
    '高级版配置快照与定向核对（对应旗舰版 config_sync/snapshot）：支持 template、account_aux、sysinit、workbench、userdef、master。传 select 时只返回目标项的 ok/different/missing/ambiguous，同时自动将完整未截断快照写入本机 ncc-baselines 供后续离线零浏览器读取与差异门禁。注意：同一 run 切换不同页面/节点时请顺序串行调用，避免并发抢占同一标签页。',
    {
      runId: id,
      requestId: id.optional(),
      pageLabel: id.optional(),
      timeoutMs: z.number().int().min(1000).max(120000).optional(),
      kind: z.enum(['template', 'account_aux', 'sysinit', 'workbench', 'userdef', 'master']),
      appcode: id.optional(),
      pagecode: id.optional(),
      pkAccchart: id.optional(),
      pkOrg: id.optional(),
      pkDefdoclist: id.optional(),
      nodetype: z.enum(['org', 'group']).optional(),
      archive: z.enum(MASTER_ARCHIVE_NAMES).optional(),
      mode: z.enum(['tree', 'defdoc_list', 'defdoc']).optional(),
      nodeType: id.optional(),
      initCodes: z.array(id).max(100).optional(),
      enablestate: id.optional(),
      includeDisabled: z.boolean().optional(),
      keyword: id.optional(),
      codes: z.array(id).max(200).optional(),
      autoOpen: z.boolean().optional(),
      target: z.enum(['auto', 'frame', 'top']).optional(),
      saveBaseline: z.boolean().default(true),
      maxReturnItems: z.number().int().min(1).max(200).optional(),
      select: z.record(z.unknown()).optional()
    },
    async ({ runId, requestId, pageLabel, timeoutMs, saveBaseline: shouldSave, maxReturnItems, ...input }) => {
      const run = service.run(runId);
      const exec = await runNccOperation(
        service,
        { runId, requestId, pageLabel, timeoutMs, hydrateFullResult: true },
        'ncc_config_snapshot',
        'configSnapshot',
        'observe',
        input,
        nccConfigScriptPath
      );
      if (exec.state !== 'succeeded' || !exec.result) return exec;
      let baseline = null;
      const host = hostFromUrl(run.url);
      if (shouldSave && host && exec.result && exec.result.stage === undefined && !exec.result.error && !exec.result.code) {
        baseline = saveBaseline(service.store.directory, {
          host,
          kind: input.kind,
          scopeKey: scopeKeyForSnapshot(input),
          data: exec.result,
          runId,
          observationId: exec.observationId
        });
      }
      return {
        ...exec,
        result: compactSnapshotResult({ ...input, maxReturnItems }, exec.result),
        ...(baseline ? { baseline } : {})
      };
    });

  add('ncc_config_preview',
    '高级版配置批量预演（只读不写入，对应 config_sync/preview）：同对象合并只读一次，逐项核对 pk_accasoa / before 现值，返回 changed / unchanged / conflict。',
    {
      runId: id,
      requestId: id.optional(),
      pageLabel: id.optional(),
      timeoutMs: z.number().int().min(1000).max(120000).optional(),
      autoOpen: z.boolean().optional(),
      changes: z.array(changeItem).min(1).max(50)
    },
    async ({ runId, requestId, pageLabel, timeoutMs, autoOpen, changes }) => {
      const seen = new Set();
      for (const c of changes) {
        const key = changeKey(c);
        check(!seen.has(key), `Duplicate target in batch: ${key}`);
        seen.add(key);
      }
      return runNccOperation(
        service,
        { runId, requestId, pageLabel, timeoutMs },
        'ncc_config_preview',
        'configPreviewBatch',
        'observe',
        { changes, autoOpen },
        nccConfigScriptPath
      );
    });

  add('ncc_config_apply',
    '高级版配置受控批量应用（对应 config_sync/apply）：须显式传 confirmHost 与一次性 requestId；写前独立复查并写独占账本 ncc-config-sync/<requestId>.jsonl，同类 account_aux 变更自动合并为单次 SaveQuickAssistAction.do 提交（saveRequests:1）并执行独立回读与本地基线刷新。',
    {
      runId: id,
      requestId: requestKey,
      confirmHost: id,
      pageLabel: id.optional(),
      timeoutMs: z.number().int().min(1000).max(120000).optional(),
      changes: z.array(changeItem).min(1).max(50)
    },
    async ({ runId, requestId, confirmHost, pageLabel, timeoutMs, changes }) => {
      const run = service.run(runId);
      const runHost = hostFromUrl(run.url);
      check(runHost && confirmHost.toLowerCase() === runHost, `confirmHost (${confirmHost}) does not match run host (${runHost})`, 'CONFIG_HOST_MISMATCH');
      check(!isReadonlyHost(runHost), `Host ${runHost} is marked read-only in BROWSER_AI_NCC_READONLY_HOSTS`, 'CONFIG_READONLY_HOST');

      const seen = new Set();
      for (const c of changes) {
        const key = changeKey(c);
        check(!seen.has(key), `Duplicate target in batch: ${key}`);
        seen.add(key);
      }

      // Fresh live preflight before opening journal or writing anything.
      const preflight = await runNccOperation(
        service,
        { runId, requestId: `${requestId}-preflight`, pageLabel, timeoutMs },
        'ncc_config_preview',
        'configPreviewBatch',
        'observe',
        { changes, autoOpen: true },
        nccConfigScriptPath
      );
      if (preflight.state !== 'succeeded' || !preflight.result) {
        throw Object.assign(new Error(preflight.error?.message || 'Preflight failed before apply'), { code: 'CONFIG_CONFLICT' });
      }
      if (!preflight.result.ok) {
        return {
          complete: false,
          saveRequests: 0,
          observationId: preflight.observationId,
          results: preflight.result.results.map(r => ({
            key: r.key,
            state: r.status === 'conflict' ? 'conflict' : 'aborted',
            ...(r.reason ? { reason: r.reason } : {})
          }))
        };
      }

      // Only account_aux has a verified batched native write contract right now; reject unimplemented write kinds cleanly before writing journal.
      const pendingWrites = changes.filter((_, i) => preflight.result.results[i].status === 'changed');
      const unsupported = pendingWrites.filter(c => c.kind !== 'account_aux');
      check(!unsupported.length, `Apply currently supports verified account_aux writes only (found: ${unsupported.map(u => u.kind).join(', ')})`, 'UNSUPPORTED_CONFIG_APPLY');

      const dir = path.join(service.store.directory, 'ncc-config-sync');
      await fs.mkdir(dir, { recursive: true });
      const journal = path.join(dir, `${requestId}.jsonl`);
      const log = await fs.open(journal, 'wx', 0o600);
      const record = async entry => {
        await log.writeFile(JSON.stringify({ runId, host: runHost, at: new Date().toISOString(), ...entry }) + '\n');
        await log.sync();
      };

      const finalResults = preflight.result.results.map(r =>
        r.status === 'unchanged'
          ? { key: r.key, state: 'unchanged', result: { unchanged: true } }
          : null
      );

      try {
        for (const r of finalResults) {
          if (r) await record({ key: r.key, state: 'unchanged' });
        }
        const groups = groupAccountAux(changes, preflight.result.results);
        if (!groups.length) {
          return { complete: true, saveRequests: 0, results: finalResults };
        }

        let saveRequests = 0;
        let lastBaseline = null;
        for (let gIdx = 0; gIdx < groups.length; gIdx++) {
          const group = groups[gIdx];
          for (const e of group.entries) {
            await record({ key: e.key, state: 'pending' });
          }
          try {
            const exec = await runNccOperation(
              service,
              { runId, requestId: `${requestId}-grp-${gIdx}`, pageLabel, timeoutMs, hydrateFullResult: true },
              'ncc_config_apply',
              'configApplyAccountAuxGroup',
              'execute',
              {
                pkAccchart: group.pkAccchart,
                auxItem: group.auxItem,
                items: group.entries.map(e => ({ accountCode: e.change.accountCode, pkAccasoa: e.change.pkAccasoa }))
              },
              nccConfigScriptPath
            );
            if (exec.state !== 'succeeded' || !exec.result?.ok) {
              const code = exec.result?.code || exec.error?.code || 'READBACK_MISMATCH';
              for (const e of group.entries) {
                const entry = { key: e.key, state: 'needs_verification', code, error: exec.result?.error || exec.error?.message };
                finalResults[e.index] = entry;
                await record(entry);
              }
              return { complete: false, saveRequests: saveRequests + (exec.result?.saves || 0), results: finalResults.filter(Boolean) };
            }
            saveRequests += exec.result.saves || 1;
            if (exec.result.snapshot) {
              lastBaseline = saveBaseline(service.store.directory, {
                host: runHost,
                kind: 'account_aux',
                scopeKey: group.pkAccchart,
                data: exec.result.snapshot,
                runId
              });
            }
            for (let k = 0; k < group.entries.length; k++) {
              const e = group.entries[k];
              const v = exec.result.verifiedItems[k];
              const entry = { key: e.key, state: 'verified', result: { verified: true, observed: v.observed } };
              finalResults[e.index] = entry;
              await record({ key: e.key, state: 'verified' });
            }
          } catch (error) {
            for (const e of group.entries) {
              const entry = { key: e.key, state: 'needs_verification', code: error.code || 'INTERNAL_ERROR', error: error.message };
              finalResults[e.index] = entry;
              await record(entry);
            }
            return { complete: false, saveRequests, results: finalResults.filter(Boolean) };
          }
        }
        return {
          complete: true,
          saveRequests,
          results: finalResults,
          ...(lastBaseline ? { baseline: lastBaseline } : {})
        };
      } finally {
        await log.close();
      }
    });

  add('ncc_baseline_read',
    '高级版离线本机基线直读（零浏览器调用，<5ms）：直接从本机 ncc-baselines 读取已缓存的工作台菜单、模板元数据（含 oid/queryAreaCode）、科目辅助核算、系统参数或基础档案。可按 keyword/codes 过滤，并回报快照年龄与是否过期。',
    {
      runId: id,
      host: id.optional(),
      kind: z.enum(['manifest', 'workbench', 'template', 'account_aux', 'sysinit', 'userdef', 'master']).default('manifest'),
      scopeKey: id.optional(),
      keyword: id.optional(),
      codes: z.array(id).max(200).optional(),
      maxRows: z.number().int().min(1).max(500).optional(),
      maxAgeMinutes: z.number().int().min(1).optional()
    },
    async ({ runId, host, ...opts }) => {
      const run = service.run(runId);
      const targetHost = host || hostFromUrl(run.url);
      return readBaseline(service.store.directory, { host: targetHost, ...opts });
    });

  add('ncc_baseline_diff',
    '高级版离线基线差异与越界门禁（零浏览器调用，对应 check-diff-scope）：对比当前快照与上一版历史快照，输出新增/删除/变更项；传 allowedKeys 时检查是否存在越界变动。',
    {
      runId: id,
      host: id.optional(),
      kind: z.enum(['workbench', 'template', 'account_aux', 'sysinit', 'userdef', 'master']),
      scopeKey: id.optional(),
      allowedKeys: z.array(id).max(200).optional()
    },
    async ({ runId, host, ...opts }) => {
      const run = service.run(runId);
      const targetHost = host || hostFromUrl(run.url);
      return diffBaseline(service.store.directory, { host: targetHost, ...opts });
    });
}

module.exports = { registerNccConfig, changeKey, groupAccountAux };
