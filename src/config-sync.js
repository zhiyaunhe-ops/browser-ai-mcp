'use strict';

const { z } = require('zod');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Script } = require('node:vm');
const { isDeepStrictEqual: equal } = require('node:util');
const { updateTemplateField } = require('./asp-template');
const { binding, prepareBinding } = require('./script-binding');
const { clientEnv } = require('./client-context');

const id = z.string().regex(/^[\w][\w.:-]*$/);
const text = z.string().trim().min(1);
const target = { microservice: id, bill: id, template: id };
const field = z.object({
  kind: z.literal('field'), ...target, group: id, field: id, designId: id,
  property: z.enum(['bShowIt', 'bIsNull', 'bCanModify', 'formula']),
  before: z.union([z.boolean(), z.string(), z.null()]), value: z.union([z.boolean(), text])
}).strict();
const labels = z.object({ zh_CN: text, en_US: text }).strict();
const enumeration = z.object({
  kind: z.literal('enum'), code: id, name: labels,
  items: z.array(z.object({ code: id, name: labels }).strict()).min(1).max(500)
}).strict();
const script = z.object({
  kind: z.literal('script'), id: z.string().regex(/^\d+$/), app: id,
  version: z.number().int().positive(), append: text, saveAndEnable: z.literal(true)
}).strict();
const udf = z.object({
  kind: z.literal('udf'), templateId: id, transactionType: id, documentName: text,
  field: z.string().regex(/^vdef[1-9]\d*$/i), fieldId: id, fieldScope: z.enum(['header', 'detail']),
  detailEntity: id.optional(), before: z.record(z.unknown()),
  changes: z.object({ caption: text.optional(), visible: z.boolean().optional(),
    formula: text.optional(), properties: z.object({ cControlType: id, cEnumType: id.optional(),
      bEnum: z.boolean().optional() }).strict().optional() }).strict()
}).strict();
const scope = { runId: text, sessionId: id.optional(), targetTenantId: id };
const batch = { ...scope, requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  changes: z.array(z.discriminatedUnion('kind', [field, enumeration, script, binding, udf])).min(1).max(50) };

function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { code: 'CONFIG_CONFLICT' });
}

// One live read per template. The CLI filter only narrows the payload;
// exact names and the data source determine which controls count.
const selection = z.object({
  dataSource: id,
  fields: z.array(id).min(1),
  expected: z.object({ visible: z.boolean().optional(), required: z.boolean().optional(),
    editable: z.boolean().optional() }).strict().optional()
}).strict();

function selectFields(template, rows, { dataSource, fields, expected = {} }) {
  const results = fields.map(fieldName => {
    const matches = rows.filter(f => f.dataSource === dataSource && f.fieldName === fieldName);
    if (matches.length !== 1) return { fieldName, status: matches.length ? 'ambiguous' : 'missing', count: matches.length };
    const { visible, required, editable } = matches[0];
    const actual = { visible, required, editable };
    const differences = Object.keys(expected).filter(k => actual[k] !== expected[k]);
    const status = differences.length ? 'different' : 'ok';
    return { fieldName, ...actual, status, differences };
  });
  return { template, dataSource, count: results.length, fields: results,
    matched: results.filter(f => f.status === 'ok').length };
}

function registerSync(operations, service, read) {
  function add(name, description, shape, method) {
    operations.set(name, { description, schema: z.object(shape).strict(), method });
  }
  function client(a) {
    const { runId, sessionId, targetTenantId } = a;
    const run = service.run(runId);
    check(sessionId || run.profileId, 'Provide sessionId or use a profile-bound run');
    check(!run.browserRole || run.browserRole === 'configuration', 'Configuration role required');
    const cli = (...argv) => read({ runId, action: 'cli', operation: 'yonbuilder_cli',
      args: { entry: 'bip-cli', targetTenantId, argv: [...argv, '--format', 'json',
        ...(sessionId ? ['--session-id', sessionId] : [])] } });
    const visibilityHelp = () => read({ runId, action: 'cli', operation: 'yonbuilder_cli',
      args: { entry: 'bip-cli', argv: ['yonbuilder', 'ui', 'set-prop', '--help'] } });
    return { cli, run, visibilityHelp, fieldSet: args => read({ runId, action: 'fields', operation: 'yonbuilder_field_set',
      args: { sessionId, targetTenantId, ...args } }) };
  }
  add('snapshot', 'Read a PC template. For targeted checks pass select: {dataSource, fields, expected?}; returns exact matches and differences in one read.', {
    ...scope, ...target, udfOnly: z.boolean().default(false), select: selection.optional()
  }, async a => {
    const { cli } = client(a);
    const names = a.select?.fields;
    const filter = [];
    if (names) {
      check(!a.udfOnly && new Set(names).size === names.length, 'Select unique fields without udfOnly');
      let prefix = names[0];
      for (const name of names) {
        while (!name.startsWith(prefix)) prefix = prefix.slice(0, -1);
      }
      if (prefix) filter.push('--field', prefix);
    }
    const data = await cli('yonbuilder', 'ui', 'fields', ...selector(a), ...filter);
    check(data.tplId === a.template && data.billNo === a.bill && data.microserviceCode === a.microservice &&
      data.count === data.fields.length && (filter.length || data.count > 0), 'Incomplete or incorrect template');
    if (a.select) return selectFields(a.template, data.fields, a.select);
    const fields = data.fields.filter(f => !a.udfOnly || /^vdef\d+$/i.test(f.fieldName));
    return { template: a.template, count: fields.length, fields };
  });
  for (const mode of ['preview', 'apply']) {
    add(mode, mode === 'preview' ? 'Check a batch without writing.' :
      'Apply once per requestId. Stop on conflict or uncertain write. Read back before retrying.', batch, async a => {
      const context = { ...client(a), service, ...a, writing: mode === 'apply' };
      const grouped = await canGroupVisibility(context);
      const plans = grouped ? await visibilityPlans(context) : await prepareBatch(context);
      if (mode === 'preview') return plans.map(p => p.preview);
      const dir = path.join(service.store.directory, 'config-sync');
      await fs.mkdir(dir, { recursive: true });
      const journal = path.join(dir, a.requestId + '.jsonl');
      const log = await fs.open(journal, 'wx', 0o600);
      const results = [];
      let recheck = fieldChecks(context);
      async function record(entry) {
        await log.writeFile(JSON.stringify({ runId: a.runId, ...entry }) + '\n');
        await log.sync();
      }
      try {
        if (grouped) return await saveVisibility(context, plans, record);
        for (const [i, plan] of plans.entries()) {
          let pending = false;
          try {
            const current = await recheck(a.changes[i], i);
            check(equal(current.preview, plan.preview), 'Changed since preflight');
            if (!current.skip) {
              await record({ key: plan.key, state: 'pending' });
              pending = true;
              // A mutation can affect other controls. Never reuse earlier reads across it.
              recheck = fieldChecks(context);
            }
            const result = current.skip ? current.unchanged || { unchanged: true } : await current.apply(record);
            const entry = { key: plan.key, state: current.skip ? 'unchanged' : 'verified', result };
            await record(a.changes[i].kind === 'script_binding' ? entry : { key: entry.key, state: entry.state });
            results.push(entry);
          } catch (error) {
            const entry = { key: plan.key, state: pending ? 'needs_verification' : 'conflict', code: error.code };
            await record(entry);
            return { complete: false, results: [...results, entry] };
          }
        }
        return { complete: true, results };
      } finally { await log.close(); }
    });
  }
}

function selector(c) {
  return ['--microservice-code', c.microservice, '--bill-no', c.bill, '--tpl-id', c.template, '--terminal', 'PC'];
}

async function canGroupVisibility({ changes, visibilityHelp }) {
  const [first] = changes;
  if (!changes.every(c => c.kind === 'field' && c.property === 'bShowIt' &&
      typeof c.before === 'boolean' && typeof c.value === 'boolean' &&
      c.template === first.template && c.group === first.group &&
      c.microservice === first.microservice && c.bill === first.bill)) return false;
  if (changes.filter(c => c.before !== c.value).length < 2) return false;
  const help = await visibilityHelp();
  return typeof help === 'string' && help.includes('MCP visibility batch v1');
}

async function visibilityRound({ cli, changes }, mode) {
  const c = changes[0];
  const items = changes.map(({ field, designId, before, value }) =>
    ({ field, designId, before: mode === 'verify' ? value : before, value }));
  const result = await cli('yonbuilder', 'ui', 'set-prop', ...selector(c), '--group-id', c.group,
    '--field', c.field, '--prop', c.property, '--value=' + c.value,
    '--field-batch', JSON.stringify(items), ...(mode === 'save' ? [] : ['--dry-run']));
  check(result.tplId === c.template && result.groupId === c.group &&
    result.dryRun === (mode !== 'save') && result.saves === (mode === 'save' ? 1 : 0) &&
    equal(result.results, items), 'Unexpected visibility batch receipt');
  return result;
}

async function visibilityPlans(ctx) {
  check(new Set(ctx.changes.map(c => c.field)).size === ctx.changes.length &&
    new Set(ctx.changes.map(c => c.designId)).size === ctx.changes.length, 'Duplicate visibility target');
  await visibilityRound(ctx, 'preview');
  return ctx.changes.map(({ template, group, field, property, before, value }) => {
    const key = [template, group, field, property].join('/');
    return { key, preview: { key, before, value }, skip: before === value };
  });
}

async function saveVisibility(ctx, plans, record) {
  for (const p of plans) {
    if (!p.skip) await record({ key: p.key, state: 'pending' });
  }
  // The CLI re-resolves every control and checks all before-values on one
  // fresh revision before issuing its only save. Never split/retry on error.
  let receipt;
  try {
    receipt = await visibilityRound(ctx, 'save');
    await visibilityRound(ctx, 'verify');
  } catch (error) {
    const results = plans.map(p => ({ key: p.key, state: 'needs_verification', code: error.code }));
    for (const entry of results) await record(entry);
    return { complete: false, results };
  }
  const results = plans.map(({ key, skip }, i) => {
    const { template, field, group, property, value } = ctx.changes[i];
    return { key, state: skip ? 'unchanged' : 'verified', result: skip ? { unchanged: true } :
      { template, field, group, property, changed: true, verified: true, value } };
  });
  for (const { key, state } of results) await record({ key, state });
  return { complete: true, saveRequests: receipt.saves, results };
}

// Only field dry runs are independent. Keep browser, enum and script plans
// in order, and settle every in-flight read before reporting a failed batch.
async function prepareBatch(ctx) {
  const preflight = fieldChecks(ctx);
  const plans = [];
  const seen = new Set();
  const width = ctx.changes.every(c => c.kind === 'field') ? 4 : 1;
  for (let start = 0; start < ctx.changes.length; start += width) {
    const chunk = ctx.changes.slice(start, start + width);
    const results = await Promise.allSettled(chunk.map((c, i) => preflight(c, start + i)));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      const plan = result.value;
      check(!seen.has(plan.key), 'Duplicate target: ' + plan.key);
      seen.add(plan.key);
      plans.push(plan);
    }
  }
  return plans;
}

// Share reads only for explicit no-ops. Changed properties still require the
// native dry run, including its mapping rules, and the independent write readback.
function fieldChecks(ctx) {
  const batches = new Map();
  const candidates = new Map();
  for (const c of ctx.changes) {
    if (c.kind !== 'field' || c.property === 'formula' || typeof c.value !== 'boolean' || c.before !== c.value) continue;
    const key = [c.microservice, c.bill, c.template].join('/');
    if (!batches.has(key)) batches.set(key, { groups: new Set(), count: 0 });
    const batch = batches.get(key);
    batch.groups.add(c.group);
    batch.count++;
    candidates.set(c, batch);
  }
  return async (c, index) => {
    const batch = candidates.get(c);
    if (batch?.count > 1) {
      batch.rows ??= readControls(ctx.cli, c, batch.groups);
      const matches = (await batch.rows)[c.group].filter(r => r.cFieldName === c.field);
      const row = matches[0];
      if (matches.length === 1 && row.id && row.iTplId === c.template && row.iBillTplGroupId === c.group &&
          row.designId === c.designId && row[c.property] === c.value) {
        const key = [c.template, c.group, c.field, c.property].join('/');
        return { key, preview: { key, before: c.before, value: c.value }, skip: true };
      }
    }
    return prepare(ctx, c, index);
  };
}

async function readControls(cli, card, groups) {
  // stdout contains display order only; the native export also contains design IDs and persisted flags.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'config-controls-'));
  try {
    const file = path.join(dir, 'controls.json');
    const result = await cli('yonbuilder', 'ui', 'list-field-order', ...selector(card),
      '--group-id', [...groups].join(','), '--output', file);
    check(result.tplId === card.template && result.billNo === card.bill &&
      result.microserviceCode === card.microservice, 'Incorrect control export');
    const rows = JSON.parse(await fs.readFile(file, 'utf8'));
    check(Object.keys(rows).length === groups.size &&
      [...groups].every(group => Array.isArray(rows[group])), 'Incomplete control export');
    return rows;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function prepare(ctx, c, index) {
  if (c.kind === 'script_binding') return prepareBinding(ctx, c);
  const { cli } = ctx;
  if (c.kind === 'field') {
    const { microservice, bill, template, field, property, group, designId, before, value } = c;
    check(property === 'formula' ? typeof value === 'string' : typeof value === 'boolean', 'Invalid property type');
    const dry = await cli('yonbuilder', 'ui', 'set-prop', ...selector(c), '--field', field,
      '--group-id', group, '--prop', property, '--value=' + value, '--dry-run');
    const row = dry.results?.[0];
    check(dry.dryRun && dry.tplId === template && dry.billNo === bill && dry.microserviceCode === microservice &&
      dry.field === field && dry.prop === property && dry.results.length === 1 && row.groupId === group &&
      row.designId === designId && equal(row.oldValue, before) &&
      (row.status === 'unchanged' || row.status === 'changed' && equal(row.newValue, value)), 'Field preview mismatch');
    const key = [template, group, field, property].join('/');
    return { key, preview: { key, before, value }, skip: row.status === 'unchanged', apply: async () => {
      const result = await ctx.fieldSet({ microservice, bill, template, field, property, group, value: String(value), terminal: '1' });
      check(result.verified && equal(result.value, value), 'Field readback mismatch');
      return result;
    } };
  }
  if (c.kind === 'udf') {
    const { kind, before, ...input } = c;
    const bound = ctx.run.profileId || clientEnv().BROWSER_AI_TARGET_TENANT_ID === ctx.targetTenantId;
    check(bound && (c.fieldScope === 'detail') === Boolean(c.detailEntity) &&
      Object.keys(c.changes).length && (!ctx.writing || Object.keys(before).length), 'Bind a configuration profile or dedicated target tenant and provide exact UDF scope');
    const identity = await cli('whoami');
    check(identity.tenantid === ctx.targetTenantId, 'UDF tenant mismatch');
    const key = [c.templateId, c.fieldId, c.field].join('/');
    const invoke = preview => updateTemplateField(ctx.service, { ...input, runId: ctx.runId,
      domain_tag: ctx.run.domain_tag, requestId: ctx.requestId + '-' + index + '-' + (preview ? require('node:crypto').randomUUID() : 'write') },
      { preview, before });
    const snapshot = await invoke(true);
    check(snapshot.inspected, 'Unable to inspect UDF');
    if (ctx.writing) check(snapshot.same, 'UDF identity or value changed');
    return { key, preview: { key, before: snapshot.before, expected: snapshot.expected, same: snapshot.same }, skip: snapshot.matches,
      apply: async () => {
        const result = await invoke(false);
        check(result.verified, 'UDF readback mismatch');
        return { runId: result.runId, after: result.after };
      } };
  }
  if (c.kind === 'enum') {
    const key = 'enum/' + c.code;
    const find = async () => {
      const list = await cli('masterdata', 'enum', 'list', '--code', c.code, '--page-size', '500');
      check(list.total === list.recordList.length, 'Incomplete enum list');
      return list.recordList.filter(r => r.code.toLowerCase() === c.code.toLowerCase());
    };
    check(new Set(c.items.map(r => r.code.toLowerCase())).size === c.items.length, 'Duplicate enum code');
    check(!(await find()).length, 'Enum already exists');
    const items = c.items.map((r, i) => ({ ...r, sortnum: i + 1, enable: 1 }));
    const data = { code: c.code, name: c.name, description: c.name, enable: 1, _status: 'Insert',
      appCode: 'BMMMM', domain: 'ucfbasedoc', appName: '统一枚举',
      measurepoint: items.map(r => ({ ...r, description: r.name, _status: 'Insert' })) };
    const args = ['masterdata', 'enum', 'save', '--data', JSON.stringify(data)];
    const dry = await cli(...args);
    check(dry.mode === 'preview (dry-run)' && dry.data.code === c.code && dry.data.enumItems === items.length, 'Enum preview mismatch');
    return { key, preview: { key, items }, apply: async () => {
      const saved = await cli(...args, '--yes');
      const found = await find();
      check(found.length === 1 && saved.id === found[0].id, 'Enum identity mismatch');
      const actual = await cli('masterdata', 'enum', 'detail', '--id', saved.id, '--raw');
      const values = actual.measurepoint.map(({ code, name, sortnum, enable }) => ({ code, name, sortnum, enable }));
      check(actual.ytenant === ctx.targetTenantId && actual.code === c.code && actual.enable === 1 &&
        equal(actual.name, c.name) && equal(values.sort((a,b) => a.sortnum-b.sortnum), items), 'Enum readback mismatch');
      return { id: saved.id, count: items.length };
    } };
  }
  const key = 'script/' + c.id;
  const get = async () => (await cli('yonbuilder', 'script', 'script-get', '--id', c.id)).data;
  const live = await get();
  check(live.id === c.id && live.type === 'billFront' && live.runType === 'front' && live.uneditable === false &&
    live.scriptVersion === c.version && live.fileContent?.trim() && !live.fileContent.includes(c.append),
    'Script version, editability or duplicate append');
  const source = live.fileContent + '\n' + c.append + '\n';
  new Script(source);
  return { key, preview: { key, version: c.version, saveAndEnable: true }, apply: async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'config-sync-'));
    const file = path.join(dir, 'append.js');
    try {
      await fs.writeFile(file, source, { mode: 0o600 });
      await cli('yonbuilder', 'script', 'script-save', '--id', c.id, '--appcode', c.app, '--file', file);
      const after = await get();
      check(after.id === c.id && after.scriptVersion > c.version && after.fileContent === source, 'Script readback mismatch');
      return { version: after.scriptVersion };
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  } };
}

module.exports = { registerSync };
