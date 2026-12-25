'use strict';

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');
const { isAdvancedEdition } = require('./product-edition');

// A name-only host search returns ten entries. Reserve two for search and
// local design knowledge. Other groups stay accessible by name via search.
const shortcuts = {
  lookup_approval_workflow: ['workflow'],
  lookup_interaction_rule: ['rule'],
  lookup_template: ['template'],
  lookup_fields: ['fields'],
  lookup_metadata: ['metadata'],
  lookup_workbench: ['workbench', 'ncc_core'],
  lookup_configuration: ['config_sync', 'ncc_config'],
  lookup_openapi: ['flagship_openapi', 'ncc_openapi']
};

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

function signatures({ edition, catalog, action, operation, names, groups }, tool) {
  if (!action) return { edition, groups };
  const args = tool === 'search' ? { query: operation ?? action, domain_tag: edition } : { domain_tag: edition };
  return { edition, action, example: tool + '(' + JSON.stringify(args) + ')',
    operations: names.map(name => signature(name, catalog.operations.get(name))) };
}

function registerSignatures(register, resolve, term, domain_tag) {
  register('search', '用友目录：按业务需求、分组或操作名查询参数。', z.object({ query: term, domain_tag }).strict(),
    ({ query, domain_tag }) => signatures(resolve({ goal: query, domain_tag }), 'search'));
  for (const [name, [flagship, advanced]] of Object.entries(shortcuts)) {
    const editions = advanced ? '旗舰版和高级版' : '旗舰版';
    register(name, editions + '只读目录：操作名、必填和可选参数。', z.object({ domain_tag }).strict(),
      ({ domain_tag }) => {
        const action = isAdvancedEdition(domain_tag) && advanced ? advanced : flagship;
        return signatures(resolve({ domain_tag, action }), name);
      });
  }
}

module.exports = { registerSignatures };
