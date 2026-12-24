'use strict';

const { isDeepStrictEqual } = require('node:util');

function valueAt(value, field) {
  for (const key of field ? field.split('.') : []) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return { found: false };
    value = value[key];
  }
  return { found: value !== undefined, value };
}

function matchesValue(condition, value) {
  return condition.check === 'nonEmptyArray' ? Array.isArray(value) && value.length > 0 :
    isDeepStrictEqual(value, condition.equals);
}

function fresh(sequence, step, lastWrite = 0) {
  return sequence > Math.max(step?.after || 0, step?.lastWrite ?? lastWrite) &&
    sequence <= (step?.through ?? Infinity);
}

// The execution status describes whether the tool ran, not whether its read
// succeeded. A top-level ok:false is the read contract's failure marker;
// nested false business values and ordinary boolean results remain valid.
function readbackUsable(value) {
  return value?.ok !== false;
}

// Executions are ordered by sequence. Only durable, independent observations count.
function acceptanceProgress(criteria, executions, lastWriteSequence = 0, steps = []) {
  const latest = new Map();
  let observations = 0;
  for (const round of executions) {
    if (round.purpose !== 'observe' || round.state !== 'succeeded' || !round.observationId || !readbackUsable(round.result)) continue;
    observations++;
    for (const condition of criteria) {
      const step = steps.find(item => item.ids.includes(condition.id));
      if (step && (round.sequence <= step.after || round.sequence > (step.through ?? Infinity))) continue;
      const { found, value } = valueAt(round.result, condition.path);
      if (found) latest.set(condition.id, {
        sequence: round.sequence, observationId: round.observationId,
        status: !fresh(round.sequence, step, lastWriteSequence) ? 'stale' :
          matchesValue(condition, value) ? 'matched' : 'mismatch'
      });
    }
  }
  return { observations, criteria: criteria.map(({ id, path }) => ({
    criterionId: id, path, ...(latest.get(id) || { status: 'unobserved' })
  })) };
}

module.exports = { acceptanceProgress, valueAt, fresh, matchesValue, readbackUsable };
