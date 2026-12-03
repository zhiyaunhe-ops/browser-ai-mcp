'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { rankDocuments } = require('../src/design-knowledge');

const rows = [
  { name: 'fixed', desc: '固定表格列', bucket: 'attrs', defaultValue: false },
  { name: 'placeholder', desc: '为空时显示占位提示', bucket: 'extProps' }
];
const doc = { id: 'pc.control.text', name: '文本输入框', aliases: ['singlelinetext'],
  sourceFile: 'pc/text/properties.yaml', kind: 'properties', document: { properties: rows } };

test('return the matching property and its polarity, not another field in the component', () => {
  const result = rankDocuments([doc], 'PC端 文本输入框 固定表格列', 0);
  assert.deepEqual(result.matches[0].property, rows[0]);
  assert.equal(result.matches[0].sourceFile, doc.sourceFile);
  assert.equal(rankDocuments([doc], '固定表格列 占位提示', 0).total, 0);
  assert.equal(rankDocuments([doc], 'singlelinetext placeholder', 0).matches[0].property.bucket, 'extProps');
});

test('absent identifiers are distinguished from known terms in incompatible fields', () => {
  assert.equal(rankDocuments([doc], '固定表格列 属性桶 启用值', 0).matches[0].property.name, 'fixed');
  assert.equal(rankDocuments([doc], 'missingFlag 属性桶 启用值', 0).total, 0);
  const missing = rankDocuments([doc], 'pc.control.text ghostFlag', 0);
  assert.deepEqual(missing.absentFromIndex, ['ghostflag']);
  assert.match(missing.finding, /不判断别名、变体或运行时是否支持/);
  const noCooccurrence = rankDocuments([doc], 'fixed placeholder', 0);
  assert.equal(noCooccurrence.total, 0);
  assert.equal(noCooccurrence.absentFromIndex, undefined);
});

test('scope by the explicit component, with stable results for ambiguous queries', () => {
  const mobile = { ...doc, id: 'mobile.control.text' };
  const docs = [mobile, doc];
  assert.deepEqual(rankDocuments(docs, 'placeholder', 0), rankDocuments(docs.slice().reverse(), 'placeholder', 0));
  assert.equal(rankDocuments(docs, 'pc.control.text placeholder', 0).matches[0].id, doc.id);
  assert.equal(rankDocuments(docs, 'notAProperty', 0).total, 0);
});

test('ordinary reference searches the reference component for multi-row selection evidence', () => {
  const refer = { ...doc, id: 'pc.control.refer', name: '参照', document: { properties: [
    { name: 'multiple', desc: '多行带入；仅直接父容器为 table 时可开启', bucket: 'attrs' }
  ] } };
  const result = rankDocuments([doc, refer], 'PC 普通参照 多行带入', 0);
  assert.equal(result.matches[0].id, refer.id);
  assert.equal(result.matches[0].property.name, 'multiple');
});

test('a long guide returns a bounded excerpt from the matching section', () => {
  const content = '# 页面\n' + '其他信息。'.repeat(220) + '\n## 排序规则\n固定列保持在首位。';
  const guide = { id: 'guides/order', name: '页面排序', kind: 'guide', sourceFile: 'order.yaml', aliases: [], document: { content } };
  const { excerpt } = rankDocuments([guide], '页面 排序规则', 0).matches[0];
  assert.equal(excerpt, '## 排序规则\n固定列保持在首位。');
});

test('keep document counts, stable pages and compact entries outside the first three', () => {
  const docs = Array.from({ length: 24 }, (_, i) => ({ ...doc, id: 'control.' + String(i).padStart(2, '0') }));
  const first = rankDocuments(docs, 'placeholder', 0), last = rankDocuments(docs, 'placeholder', first.nextOffset);
  assert.equal(first.total, 24);
  assert.equal(first.nextOffset, 20);
  assert.equal(first.matches.filter(m => m.property).length, 3);
  assert.equal(last.nextOffset, null);
  assert.deepEqual([...first.matches, ...last.matches].map(m => m.id), docs.map(d => d.id));
});

test('an updated local knowledge export invalidates the warm index in the same process', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'design-knowledge-'));
  t.after(() => fs.rm(root, { recursive: true }));
  const src = path.join(root, 'src');
  const runtime = path.join(root, '.runtime');
  await Promise.all([fs.mkdir(src), fs.mkdir(runtime)]);
  const modulePath = path.join(src, 'design-knowledge.js');
  await fs.copyFile(require.resolve('../src/design-knowledge'), modulePath);
  const { designKnowledge } = require(modulePath);
  const index = path.join(runtime, 'luban-design.json');
  await fs.writeFile(index, JSON.stringify({ version: 'v1', docs: [doc] }));
  assert.equal((await designKnowledge({ query: 'placeholder' })).total, 1);
  await fs.writeFile(index, JSON.stringify({ version: 'v2', docs: [] }));
  const refreshed = await designKnowledge({ query: 'placeholder' });
  assert.equal(refreshed.version, 'v2');
  assert.equal(refreshed.total, 0);
});

test('axis synonyms keep direction, component and identifier on the same property', () => {
  const table = { ...doc, id: 'pc.section.table', name: '表格', document: { properties: [
    { name: 'mergeCells', bucket: 'extProps', desc: 'true 上下相同值的单元格合并显示' }
  ] } };
  assert.equal(rankDocuments([table], 'PC 表格 纵向合并 属性桶', 0).matches[0].property.name, 'mergeCells');
  assert.equal(rankDocuments([table], 'PC 表格 横向合并 属性桶', 0).total, 0);
  assert.equal(rankDocuments([table], 'PC 表格 纵向合并 unknownFlag', 0).total, 0);
});
