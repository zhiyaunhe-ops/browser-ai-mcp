'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');

async function designKnowledge({ query, id, property, offset = 0 }) {
  if (Boolean(query) === Boolean(id) || (property && !id)) {
    throw Object.assign(new Error('Use query to search, or id to read; property requires id.'), { code: 'INVALID_ARGUMENT' });
  }
  const file = path.join(__dirname, '../.runtime/luban-design.json');
  let raw;
  try { raw = await fs.readFile(file, 'utf8'); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    throw Object.assign(new Error('Import the local design export with scripts/import-luban-design.py first.'), { code: 'KNOWLEDGE_NOT_INSTALLED' });
  }
  const { version, docs } = JSON.parse(raw);
  if (id) {
    const doc = docs.find(item => item.id === id);
    if (!doc) throw Object.assign(new Error('Unknown design document ID.'), { code: 'NOT_FOUND' });
    if (!property) return { version, ...doc };
    const item = doc.document.properties?.find(p => p.name === property);
    if (!item) throw Object.assign(new Error('Property not listed for this document.'), { code: 'NOT_FOUND' });
    return { version, id, sourceFile: doc.sourceFile, property: item };
  }
  const terms = query.toLowerCase().split(/\s+/);
  const matches = docs.map(doc => {
    const labels = [doc.id, doc.name, ...doc.aliases].join(' ').toLowerCase();
    const body = (doc.document.content || '').toLowerCase();
    const scores = terms.map(t => labels.includes(t) ? 3 : body.includes(t) ? 1 : 0);
    return { doc, score: scores.includes(0) ? 0 : scores.reduce((a, b) => a + b, 0) };
  }).filter(hit => hit.score).sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
  return { version, total: matches.length, matches: matches.slice(offset, offset + 20).map(({ doc: { id, name, kind } }) => ({ id, name, kind })),
    nextOffset: offset + 20 < matches.length ? offset + 20 : null };
}

module.exports = { designKnowledge };
