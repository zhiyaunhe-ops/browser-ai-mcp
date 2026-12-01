'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');

const words = new Intl.Segmenter('zh', { granularity: 'word' });
const glue = new Set(['的', '了', '是', '在', '和', '与', '时', '中', '端', '怎么', '如何', '哪个', '什么', '请问', '属性', '属性名', '桶', '默认值']);
const normalize = s => s.normalize('NFKC').toLowerCase();
function queryTerms(query) {
  const parts = normalize(query).match(/[\p{Script=Han}]+|[\p{Script=Latin}\d_]+(?:[./:-][\p{Script=Latin}\d_]+)*/gu) || [];
  const groups = [...new Set(parts)].map(term => ({
    term, words: /\p{Script=Han}/u.test(term)
      ? [...words.segment(term)].map(x => x.segment).filter(w => !glue.has(w)) : [term]
  })).filter(group => group.words.length);
  return groups.length ? groups : parts.map(term => ({ term, words: [term] }));
}

const answerFields = new Set(['属性名', '属性名称', '属性桶', '数据类型', '值类型', '启用值', '静态默认值', '默认值']);

function rankDocuments(docs, query, offset, intent = '') {
  const groups = queryTerms(query);
  const exact = rankGroups(docs, groups, offset, intent);
  if (exact.total) return exact;
  // The agent sometimes appends the requested answer columns to its search terms.
  const subject = groups.filter(g => !answerFields.has(g.term));
  return subject.length && subject.length < groups.length ? rankGroups(docs, subject, offset, intent) : exact;
}

function rankGroups(docs, groups, offset, intent) {
  const context = normalize(intent);
  const terminals = new Set(context.match(/\b(?:pc|mobile)\b/g) || []);
  if (!groups.length) return { total: 0, matches: [], nextOffset: null };
  const hits = [];
  const missing = new Set(groups.map(g => g.term).filter(t => /^[a-z][a-z0-9._:/-]*$/.test(t)));
  for (const doc of docs) {
    const labels = [doc.id, doc.name, ...doc.aliases].map(normalize);
    const labelText = labels.join(' ');
    const content = doc.document.content || '';
    const sections = content.length <= 850 ? [content] : content.split(/(?=^#{1,6} )/m);
    const passages = doc.kind === 'guide'
      ? sections.filter(Boolean).map(text => ({ text, heading: text.split('\n', 1)[0] }))
      : doc.document.properties.map(p => ({ text: [p.name, p.desc, p.defaultValue, p.bucket].join(' '), field: p }));
    const body = normalize(content);
    if (missing.size) {
      const indexed = [labelText, body, ...passages.map(p => normalize(p.text))].join('\n');
      for (const term of missing) if (indexed.includes(term)) missing.delete(term);
    }
    // Preserve guide-wide keyword matches, but never combine two unrelated component properties.
    let best;
    for (const passage of passages) {
      const text = normalize(passage.text), heading = normalize(passage.heading || '');
      const field = passage.field && normalize(passage.field.name);
      let score = 0, local = 0;
      for (const g of groups) {
        const { term } = g;
        const label = labels.includes(term) ? 12 : labelText.includes(term) ? 6 : 0;
        const passageMatch = g.words.some(w => text.includes(w)) && g.words.every(w => labelText.includes(w) || text.includes(w));
        const here = field === term ? 11 : heading.includes(term) ? 5 : text.includes(term) ? 3 : passageMatch ? 2 : 0;
        const coverage = g.words.every(w => labelText.includes(w) || body.includes(w));
        if (!(label || here || body.includes(term) || coverage)) { score = -1; break; }
        // The evidence should explain the terms not already answered by the document title.
        score += label ? label + Math.min(here, 1) : here || 1;
        local += here;
      }
      if (score < 0 || (best && score <= best.score)) continue;
      best = { score, passage: local ? passage : null };
    }
    if (best) {
      // A shared property can occur on many components. Break ties with the current step,
      // without widening the query or overriding an explicitly different component.
      const component = labels.some(label => label.length > 1 && context.includes(label));
      const terminal = terminals.has(doc.id.split('.')[0]);
      hits.push({ doc, ...best, scope: Number(component) * 2 + Number(terminal) });
    }
  }
  hits.sort((a, b) => b.score - a.score || b.scope - a.scope || a.doc.id.localeCompare(b.doc.id));
  const matches = hits.slice(offset, offset + 20).map(({ doc, passage }, i) => {
    const match = { id: doc.id, name: doc.name, kind: doc.kind };
    if (i < 3 && passage) {
      match.sourceFile = doc.sourceFile;
      if (passage.field) match.property = passage.field;
      else {
        const lines = passage.text.trim().split('\n');
        // Anchor long sections at a matching line, rather than quoting an unrelated introduction.
        let start = 0;
        if (passage.text.length > 850) {
          const scores = lines.map(line => groups.filter(g => normalize(line).includes(g.term)).length);
          start = Math.max(0, scores.indexOf(Math.max(...scores)) - 1);
        }
        match.excerpt = lines.slice(start).join('\n').slice(0, 850);
      }
    }
    return match;
  });
  return { total: hits.length, matches, nextOffset: offset + matches.length < hits.length ? offset + matches.length : null,
    ...(!hits.length && missing.size ? { absentFromIndex: [...missing],
      finding: `已查本版本全部 ${docs.length} 份文档的标识、名称、别名、指南正文和属性检索字段，未找到所列标识。近似名称不能作为这些标识的来源。` } : {}) };
}

async function designKnowledge({ query, id, property, offset = 0 }, intent) {
  if (Boolean(query) === Boolean(id) || (property && !id)) {
    throw Object.assign(new Error('Pass args: {query: "关键词"} to search, or args: {id, property?} to read.'), { code: 'INVALID_ARGUMENT' });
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
  return { version, ...rankDocuments(docs, query, offset, intent) };
}

module.exports = { designKnowledge, rankDocuments };
