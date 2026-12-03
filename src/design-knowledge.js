'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');

const words = new Intl.Segmenter('zh', { granularity: 'word' });
const glue = new Set(['的', '了', '是', '在', '和', '与', '时', '中', '端', '怎么', '如何', '哪个', '什么', '请问', '属性', '属性名', '桶', '默认值']);
const normalize = s => s.normalize('NFKC').toLowerCase();
const componentNames = new Map([['普通参照', '参照']]);
function queryTerms(query) {
  const parts = normalize(query).match(/[\p{Script=Han}]+|[\p{Script=Latin}\d_]+(?:[./:-][\p{Script=Latin}\d_]+)*/gu) || [];
  const groups = [...new Set(parts.map(term => componentNames.get(term) || term))].map(term => ({
    term, words: /\p{Script=Han}/u.test(term)
      ? [...words.segment(term)].map(x => x.segment).filter(w => !glue.has(w)) : [term]
  })).filter(group => group.words.length);
  return groups.length ? groups : parts.map(term => ({ term, words: [term] }));
}

const answerFields = new Set(['属性名', '属性名称', '属性桶', '数据类型', '值类型', '启用值', '静态默认值', '默认值', '分组', '属性分组', '取值类型', '类型', '取值', '版本', '文档id']);

function rankDocuments(docs, query, offset) {
  return searchIndex(prepareIndex(docs), query, offset);
}

function searchIndex(index, query, offset) {
  const groups = queryTerms(query);
  const exact = rankGroups(index, groups, offset);
  if (exact.total) return exact;
  // The agent sometimes appends the requested answer columns to its search terms.
  const subject = groups.filter(g => !answerFields.has(g.term));
  const narrowed = subject.length && subject.length < groups.length ? rankGroups(index, subject, offset) : exact;
  if (narrowed.total) return narrowed;
  // Expand axis terminology only on a miss. Preserve both direction and operation,
  // exact identifiers, and the requirement that one property supports all terms.
  const axes = { '纵向': '上下', '垂直': '上下', '横向': '左右', '水平': '左右' };
  const expanded = query.replace(/(纵向|垂直|横向|水平)(?=合并)/g, (_, axis) => axes[axis] + ' ')
    .replace(/(?:内容|文本)?(?:靠|居)(左|右)/g, '$1对齐').replace(/文本对齐/g, '对齐');
  if (expanded === query) return narrowed;
  const retry = queryTerms(expanded).filter(g => !answerFields.has(g.term));
  return rankGroups(index, retry, offset);
}

function prepareIndex(docs) {
  return docs.map(doc => {
    const labels = [doc.id, doc.name, ...doc.aliases].map(normalize);
    const labelText = labels.join(' ');
    const content = doc.document.content || '';
    const sections = content.length <= 850 ? [content] : content.split(/(?=^#{1,6} )/m);
    const rawPassages = doc.kind === 'guide'
      ? sections.filter(Boolean).map(text => ({ text, heading: text.split('\n', 1)[0] }))
      : doc.document.properties.map(field => ({ text: [field.name, field.desc, field.defaultValue, field.bucket].join(' '), field }));
    const body = normalize(content);
    const passages = rawPassages.map(passage => ({ ...passage, normalized: normalize(passage.text),
      heading: normalize(passage.heading || ''), fieldName: passage.field && normalize(passage.field.name) }));
    const indexed = [labelText, body, ...passages.map(p => p.normalized)].join('\n');
    return { doc, labels, labelText, body, passages, indexed };
  });
}

function rankGroups(index, groups, offset) {
  if (!groups.length) return { total: 0, matches: [], nextOffset: null };
  const hits = [];
  const missing = new Set(groups.map(g => g.term).filter(t => /^[a-z][a-z0-9._:/-]*$/.test(t)));
  for (const { doc, labels, labelText, body, passages, indexed } of index) {
    for (const term of missing) if (indexed.includes(term)) missing.delete(term);
    const terms = groups.map(({ term, words }) => ({ term, words,
      label: labels.includes(term) ? 12 : labelText.includes(term) ? 6 : 0,
      inBody: body.includes(term) || words.every(w => labelText.includes(w) || body.includes(w)) }));
    // Preserve guide-wide keyword matches, but never combine two unrelated component properties.
    let best;
    for (const passage of passages) {
      const { normalized: text, heading, fieldName } = passage;
      let score = 0, local = 0;
      for (const { term, words, label, inBody } of terms) {
        const here = fieldName === term ? 11 : heading.includes(term) ? 5 : text.includes(term) ? 3 :
          words.some(w => text.includes(w)) && words.every(w => labelText.includes(w) || text.includes(w)) ? 2 : 0;
        if (!(label || here || inBody)) { score = -1; break; }
        // The evidence should explain the terms not already answered by the document title.
        score += label ? label + Math.min(here, 1) : here || 1;
        local += here;
      }
      if (score < 0 || (best && score <= best.score)) continue;
      best = { score, passage: local ? passage : null };
    }
    if (best) hits.push({ doc, ...best });
  }
  hits.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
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
      finding: `已查本版本全部 ${index.length} 份文档的标识、名称、别名、指南正文和属性检索字段，未找到所列标识。这只证明精确标识未收录，不判断别名、变体或运行时是否支持；只问是否收录，到此即可引用。近似名称不能作为这些标识的来源。` } : {}) };
}

const file = path.join(__dirname, '../.runtime/luban-design.json');
let cachedKnowledge;

async function readKnowledge() {
  try {
    const { ino, mtimeMs, ctimeMs, size } = await fs.stat(file);
    const revision = `${ino}:${mtimeMs}:${ctimeMs}:${size}`;
    if (cachedKnowledge?.revision !== revision) {
      const knowledge = JSON.parse(await fs.readFile(file, 'utf8'));
      cachedKnowledge = { revision, ...knowledge, byId: new Map(knowledge.docs.map(doc => [doc.id, doc])) };
    }
    return cachedKnowledge;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    cachedKnowledge = undefined;
    throw Object.assign(new Error('Import the local design export with scripts/import-luban-design.py first.'), { code: 'KNOWLEDGE_NOT_INSTALLED' });
  }
}

async function designKnowledge({ query, id, property, offset = 0 }) {
  if (Boolean(query) === Boolean(id) || (property && !id)) {
    throw Object.assign(new Error('Use query to search, or id to read; property requires id.'), { code: 'INVALID_ARGUMENT' });
  }
  const knowledge = await readKnowledge();
  const { version, byId } = knowledge;
  if (id) {
    const doc = byId.get(id);
    if (!doc) throw Object.assign(new Error('Unknown design document ID.'), { code: 'NOT_FOUND' });
    if (!property) return { version, ...doc };
    const item = doc.document.properties?.find(p => p.name === property);
    if (!item) throw Object.assign(new Error('Property not listed for this document.'), { code: 'NOT_FOUND' });
    return { version, id, sourceFile: doc.sourceFile, property: item };
  }
  knowledge.index ??= prepareIndex(knowledge.docs);
  return { version, ...searchIndex(knowledge.index, query, offset) };
}

module.exports = { designKnowledge, rankDocuments };
