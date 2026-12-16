'use strict';

const fs = require('node:fs');
const { Script } = require('node:vm');

// The portable distribution ships the compiled command only. Reuse its own
// field resolver and save code: one settings revision in, one uiData array out.
async function visibilityBatch(input, resolve, save) {
  const items = JSON.parse(input.fieldBatch);
  if (!Array.isArray(items) || items.length < 2 || items.length > 50 ||
      input.prop !== 'bShowIt' || !input.groupId || input.field !== items[0].field ||
      input.value !== String(items[0].value)) throw new Error('Invalid visibility batch');
  const seen = new Set();
  const updates = [];
  const results = [];
  for (const item of items) {
    if (!item.field || !item.designId || seen.has(item.designId) ||
        typeof item.before !== 'boolean' || typeof item.value !== 'boolean') {
      throw new Error('Invalid or duplicate control');
    }
    seen.add(item.designId);
    const rows = await resolve(item.field, String(item.value));
    const row = rows[0];
    if (rows.length !== 1 || !row.target.id || row.target.iTplId !== input.tplId ||
        row.target.iBillTplGroupId !== input.groupId || row.target.cFieldName !== item.field ||
        row.target.designId !== item.designId || row.oldValue !== item.before ||
        row.newValue !== item.value || row.status !== (item.before === item.value ? 'unchanged' : 'changed')) {
      throw new Error('Control or value changed: ' + item.field);
    }
    if (row.status === 'changed') updates.push(row);
    results.push({ field: item.field, designId: item.designId, before: row.oldValue, value: row.newValue });
  }
  if (!input.dryRun && updates.length) await save(updates);
  return { tplId: input.tplId, groupId: input.groupId, dryRun: Boolean(input.dryRun),
    saves: !input.dryRun && updates.length ? 1 : 0, results };
}

function patch(source) {
  const option = 'C([F({type:B(),description:"MCP visibility batch v1"})],Ia.prototype,"fieldBatch");';
  if (source.includes(option)) return source;
  function unique(marker) {
    const index = source.indexOf(marker);
    if (index < 0 || source.lastIndexOf(marker) !== index) throw new Error('Review installed set-prop: ' + marker);
    return index;
  }
  const schema = unique('var Ia=class{};') + 'var Ia=class{};'.length;
  const start = unique(',T=nS(D,o);if(!T)throw new j');
  const end = unique('let _=R.filter(S=>S.status==="changed"),V=');
  const submit = unique('_.length>0&&await _2(r,{ownDomain:a,billNo:i,tplId:u');
  const finish = unique('let H=R.filter(S=>S.status==="unchanged").length');
  const resolve = source.slice(start + 1, end);
  const save = source.slice(submit, finish);
  if (!(schema < start && start < end && end < submit && submit < finish) ||
      !resolve.includes('saveChange:T2(') || !save.includes('uiData:_.map(')) throw new Error('Unexpected batch adapter');
  const extension = ';if(e.fieldBatch!==undefined)return (' + visibilityBatch.toString() +
    ')(e,async(o,l)=>{let ' + resolve + 'return R},async _=>{' + save + '});let ';
  return source.slice(0, schema) + option + source.slice(schema, start) + extension + source.slice(start + 1);
}

if (require.main === module) {
  const file = fs.realpathSync(process.argv[2]);
  const original = fs.readFileSync(file, 'utf8');
  const updated = patch(original);
  if (updated !== original) {
    new Script(updated);
    fs.copyFileSync(file, file + '.before-visibility-batch', fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(file + '.batch-new', updated, { flag: 'wx' });
    fs.renameSync(file + '.batch-new', file);
  }
}
module.exports = { visibilityBatch, patch };
