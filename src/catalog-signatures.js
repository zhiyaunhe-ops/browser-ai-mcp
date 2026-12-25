'use strict';

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');
const { DEFAULT_EDITION, isAdvancedEdition } = require('./product-edition');

// Tool discovery in some hosts indexes names only. Bind each name to one
// edition and one group, without advertising the group's business methods.
function toolName(edition, action) {
  if (isAdvancedEdition(edition)) return 'lookup_advanced_' + action.replace(/^ncc_/, '');
  if (action === 'workflow') return 'lookup_approval_workflow';
  if (action === 'rule') return 'lookup_interaction_rule';
  return 'lookup_' + action;
}

function signature(operation, { description, schema }) {
  // Project the actual input contract, not a second set of parameter lists.
  // Moving properties would invalidate references into the original tree.
  const input = zodToJsonSchema(schema, { $refStrategy: 'none' });
  const required = {}, optional = {};
  for (const [key, spec] of Object.entries(input.properties)) {
    const target = input.required?.includes(key) ? required : optional;
    target[key] = spec.type && Object.keys(spec).length === 1 ? spec.type : spec;
  }
  return { operation, description, required, optional };
}

function signatures({ edition, catalog, action, names, groups }) {
  if (!action) return { edition, tools: Object.keys(groups).map(key => toolName(edition, key)) };
  return { edition, action, example: toolName(edition, action) + '({})',
    operations: names.map(name => signature(name, catalog.operations.get(name))) };
}

function registerSignatures(register, resolve, term, domain_tag) {
  register('search', '用友目录：按业务需求、分组或操作名查询参数。', z.object({ query: term, domain_tag }).strict(),
    ({ query, domain_tag }) => signatures(resolve({ goal: query, domain_tag })));
  for (const edition of [DEFAULT_EDITION, '高级版']) {
    const { groups } = resolve({ domain_tag: edition });
    for (const action of Object.keys(groups)) {
      const name = toolName(edition, action);
      register(name, edition + '只读目录：操作名、必填和可选参数。', z.object({}).strict(),
        () => signatures(resolve({ domain_tag: edition, action })));
    }
  }
}

module.exports = { registerSignatures };
