'use strict';

const { createHash } = require('node:crypto');
const { Script } = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { isDeepStrictEqual } = require('node:util');
const { z } = require('zod');

const code = z.string().regex(/^[\w][\w.:-]*$/);
const scriptId = z.string().regex(/^[1-9]\d*$/);
const version = z.number().int().nonnegative().safe();
const before = z.object({ id: scriptId, version, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const binding = z.object({
  kind: z.literal('script_binding'), origin: z.string().url(), profileId: code,
  appcode: code, billno: code, domain: code, source: z.string().min(1).max(1000000),
  before: before.nullable().optional(), saveAndEnable: z.literal(true)
}).strict();

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { code: 'CONFIG_CONFLICT' });
}

async function prepareBinding(ctx, c) {
  const { run, cli, targetTenantId } = ctx;
  const { origin, profileId, appcode, billno, domain, source } = c;
  check(!ctx.sessionId && profileId === run.profileId && run.browserRole === 'configuration' &&
    origin.startsWith('https://') && new URL(run.url).origin === origin, 'Use the matching configuration profile and origin');
  check(source.trim() && !source.includes('\0') && Buffer.from(source).toString() === source, 'Invalid script source');
  new Script(source);
  check((await cli('whoami'))?.tenantid === targetTenantId, 'Script tenant mismatch');
  const key = ['script_binding', origin, targetTenantId, appcode, billno].join('/');
  const sha256 = digest(source);
  const invoke = (...args) => cli('yonbuilder', 'script', ...args);
  async function inspect() {
    const list = await invoke('script-list', '--appcode', appcode, '--type', 'billFront', '--full');
    check(Array.isArray(list) && list.every(r => r?.type === 'billFront' && r.fkAppCode === appcode &&
      typeof r.billno === 'string' && r.billno && scriptId.safeParse(r.id).success), 'Incomplete script inventory');
    const matches = list.filter(r => r.billno.toLowerCase() === billno.toLowerCase());
    if (!matches.length) return null;
    const row = matches[0];
    check(matches.length === 1 && row.billno === billno && row.ownDomain === domain &&
      (row.dr === undefined || row.dr === 0), 'Ambiguous, deleted or incorrect binding');
    const live = (await invoke('script-get', '--id', row.id))?.data;
    check(live?.id === row.id && live.type === 'billFront' && live.runType === 'front' &&
      live.uneditable === false && version.safeParse(live.scriptVersion).success &&
      (row.scriptVersion == null || row.scriptVersion === live.scriptVersion) &&
      typeof live.fileContent === 'string', 'Invalid script readback');
    return { id: row.id, version: live.scriptVersion, sha256: digest(live.fileContent) };
  }

  const initial = await inspect();
  const skip = initial?.sha256 === sha256 && initial.version > 0;
  const preview = { key, profileId, domain, before: initial, sha256, pageLoad: 'unverified',
    action: skip ? 'unchanged' : !initial ? 'bind_and_save' : initial.sha256 === digest('') ? 'save' : 'conflict' };
  if (ctx.writing) {
    check(isDeepStrictEqual(c.before, initial), 'Supply the current preview before value');
    check(preview.action !== 'conflict', 'Existing script differs. Use a reviewed script append instead');
  }
  return { key, preview, skip, unchanged: { unchanged: true, ...initial, domain, profileId, pageLoad: 'unverified' },
    async apply(record) {
      // Keep this reservation after any uncertain mutation, even across request IDs.
      const lock = path.join(ctx.service.store.directory, 'config-sync', 'binding-' + digest(key.toLowerCase()) + '.lock');
      await fs.writeFile(lock, ctx.requestId, { flag: 'wx', mode: 0o600 });
      let pending = false;
      try {
        check(isDeepStrictEqual(await inspect(), initial), 'Binding changed before write');
        let current = initial;
        if (!current) {
          await record({ key, state: 'binding', domain, profileId, sha256 });
          pending = true;
          const bound = (await invoke('mdf-bind', '--appcode', appcode, '--billno', billno, '--domain', domain))?.data;
          check(bound?.fkAppCode === appcode && bound.billno === billno && bound.type === 'billFront' &&
            scriptId.safeParse(bound.id).success && (bound.scriptVersion == null || version.safeParse(bound.scriptVersion).success), 'Unexpected binding receipt');
          await record({ key, state: 'registered', id: bound.id, version: bound.scriptVersion });
          current = await inspect();
          check(current?.id === bound.id && current.sha256 === digest('') &&
            (bound.scriptVersion == null || current.version === bound.scriptVersion), 'Binding readback mismatch');
        }
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'config-binding-'));
        try {
          const file = path.join(dir, 'source.js');
          await fs.writeFile(file, source, { mode: 0o600 });
          await record({ key, state: 'saving', domain, profileId, before: current, sha256 });
          pending = true;
          const saved = (await invoke('script-save', '--id', current.id, '--appcode', appcode, '--file', file))?.data;
          check(saved?.id === current.id && saved.type === 'billFront' && saved.recordId, 'Invalid save receipt');
        } finally { await fs.rm(dir, { recursive: true, force: true }); }
        const after = await inspect();
        check(after?.id === current.id && after.version > current.version && after.sha256 === sha256,
          'Script save readback mismatch');
        await record({ key, state: 'readback', after });
        pending = false;
        return { before: current, ...after, saveAndEnable: true, pageLoad: 'unverified' };
      } finally {
        if (!pending) await fs.unlink(lock);
      }
    } };
}

module.exports = { binding, prepareBinding };
