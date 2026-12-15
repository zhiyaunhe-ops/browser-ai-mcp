'use strict';

const script = require('node:url').pathToFileURL(require('node:path').join(__dirname, '../scripts/asp-template.mjs')).href;
const { edition } = require('./service');
const workbench = 'https://global.yonyoucloud.com/';

async function updateTemplateField(service, input, guard) {
  const { requestId, templateId, transactionType, field, changes, documentName, fieldScope, detailEntity, fieldId } = input;
  const selection = { documentName, fieldScope, detailEntity, fieldId };
  const desired = { ...changes.properties };
  if (changes.caption !== undefined) desired['UI#cShowCaption'] = changes.caption;
  if (changes.visible !== undefined) desired.bShowIt = changes.visible;
  if (changes.formula) desired.formula = { expression: changes.formula, display: '' };
  const criteria = [{ id: 'properties', path: 'matches', equals: true }, { id: 'template', path: 'templateId', equals: templateId }];
  const run = service.begin({ requestId: 'asp-template:' + requestId, url: workbench, ...edition(input.domain_tag),
    goal: JSON.stringify({ templateId, transactionType, field, desired, ...selection }), criteria });
  const runId = run.runId;
  const runScope = { runId, ...edition(run.domain_tag) };

  async function round(step, purpose, args, pageLabel = 'p1') {
    const code = 'const workflow = await import(' + JSON.stringify(script) + '); return await workflow.' + step + '(task, page, input);';
    // A retry may load a newer script revision. Resume the round already
    // attached to this business request instead of submitting a changed script.
    const previous = run.sequence && service.executions(runId).find(item => item.requestId === step);
    let execution = previous
      ? (await service.get({ runId, executionId: previous.executionId, limit: 1 })).executions[0]
      : await service.browserRun({ runId, requestId: step, purpose, code, pageLabel, args, timeoutMs: 120000 });
    while (['queued', 'running'].includes(execution.state)) {
      await new Promise(resolve => setTimeout(resolve, 400));
      const state = await service.get({ runId, executionId: execution.executionId, limit: 1 });
      execution = state.executions[0];
    }
    // The public execution view shortens large results. Field inspection needs
    // the full catalog, including options for every property on this control.
    if (execution.result?.truncated === true) {
      return service.store.get('execution', execution.executionId);
    }
    return execution;
  }
  const finish = (outcome, note, verification = []) => service.finish({ runId, requestId: 'finish-' + outcome,
    outcome, decision: 'no-change', note, verification });
  async function interrupted(execution) {
    if (execution.state === 'failed') await finish('failed', execution.error.message);
    return { ...runScope, status: execution.state, error: execution.error, executionId: execution.executionId };
  }
  const lookup = await round('locateModel', 'observe', { templateId, transactionType, field, desired, ...selection });
  if (lookup.state !== 'succeeded') return interrupted(lookup);
  const { designerUrl, pageLabel, values: before, properties: _properties, matches, ...identity } = lookup.result;
  if (identity.status) {
    await finish('cancelled', identity.status);
    return { ...runScope, ...identity };
  }
  if (guard) {
    const same = identity.templateId === templateId && identity.fieldId === fieldId &&
      identity.fieldScope === fieldScope && identity.field === field &&
      require('node:util').isDeepStrictEqual(before, guard.before);
    if (guard.preview || !same) {
      await finish('cancelled', 'Configuration inspection only');
      if (!same && !guard.preview) throw new Error('UDF identity or value changed');
      return { ...runScope, before, expected: desired, inspected: true, same, matches };
    }
  }
  const target = { ...identity, designerUrl, desired };
  let write;
  if (!matches) {
    write = await round('updateModel', 'execute', target, pageLabel);
    if (write.state === 'outcome_unknown' && !write.executionStopped) return interrupted(write);
  }
  const observed = await round('verifyModel', 'observe', target);
  if (observed.state !== 'succeeded') return interrupted(observed);
  const actual = observed.result;
  const verified = sameField(actual, identity) && actual.matches === true;
  const verification = criteria.map(c => ({ criterionId: c.id, observationId: observed.observationId }));
  await finish(verified ? 'succeeded' : 'failed', verified ? 'Read the field model in a fresh designer' :
    'Reopened designer did not show the requested properties', verification);
  return { ...runScope, ...identity, designerUrl, before, expected: desired, after: actual.values, properties: actual.properties,
    verified, observationId: observed.observationId,
    status: verified ? write?.result?.changed ? 'updated' : write ? 'verified' :
      Object.keys(desired).length ? 'already_set' : 'inspected' : 'verification_failed',
    ...(write?.result?.savePost ? { savePost: write.result.savePost } : {}),
    ...(write?.error ? { writeError: write.error.message } : {}) };
}
function sameField(observed, selected, fieldNid) {
  // Some designers allocate fresh node IDs when reopened. Their persisted
  // field ID or a unique exact field code in the scoped entity can identify it.
  if (fieldNid && observed.nid !== fieldNid) return false;
  const idKey = selected.fieldId ? 'fieldId' : 'nid';
  const matchedId = selected[idKey] === undefined || observed[idKey] === selected[idKey] ||
    (!selected.fieldId && !fieldNid && observed.reopenedByFieldCode === true);
  return matchedId && ['templateId', 'field', 'billNo', 'fieldScope', 'entityCode'].every(key =>
    selected[key] === undefined || observed[key] === selected[key]);
}
module.exports = { updateTemplateField };
