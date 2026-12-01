'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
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
  assert.deepEqual(rankDocuments([doc], 'pc.control.text ghostFlag', 0).absentFromIndex, ['ghostflag']);
  const noCooccurrence = rankDocuments([doc], 'fixed placeholder', 0);
  assert.equal(noCooccurrence.total, 0);
  assert.equal(noCooccurrence.absentFromIndex, undefined);
});

test('use current intent only to break ties between matches for a shared property', () => {
  const mobile = { ...doc, id: 'mobile.control.text' };
  const docs = [mobile, doc];
  assert.equal(rankDocuments(docs, '占位提示 placeholder', 0, 'PC 端文本输入框的问题').matches[0].id, doc.id);
  assert.equal(rankDocuments(docs, 'mobile.control.text placeholder', 0, 'PC 端文本输入框的问题').matches[0].id, mobile.id);
  assert.equal(rankDocuments(docs, 'notAProperty', 0, 'PC 端文本输入框的问题').total, 0);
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
