'use strict';

const { classify } = require('./flagship-contract');

// Match business objects, not arbitrary occurrences of "query" in a design task.
const objects = [
  ['客户', 'Customer', ['customer', 'merchant']],
  ['供应商', 'Supplier', ['supplier', 'vendor']],
  ['员工', 'Employee', ['employee', 'staff']],
  ['部门', 'Department', ['department', 'dept', 'admindept']],
  ['物料', 'Material', ['material']],
  ['销售订单', 'Sales Order', ['salesorder']],
  ['采购订单', 'Purchase Order', ['purchaseorder']],
  ['应收单', 'Receivable Bill', ['receivablebill']],
  ['应付单', 'Payable Bill', ['payablebill']],
  ['付款单', 'Payment Bill', ['paymentbill']],
  ['收款单', 'Receipt Bill', ['receiptbill']],
  ['差旅报销单', 'Travel Expense Bill', ['travelexpensebill']],
  ['费用报销单', 'Expense Bill', ['expensebill']],
  ['报销单', 'Expense Bill', ['expensebill', 'billmanage', 'rbsm']],
  ['借款单', 'Loan Bill', ['loanbill']],
  ['还款单', 'Return Bill', ['returnbill']],
  ['费用项目', 'Expense Item', ['expenseitem']],
  ['角色', 'Role', ['role']],
  ['业务单元', 'Business Unit', ['orgunit', 'funcorg']],
  ['审批任务', 'Approval Task', ['tasks', 'procesInstances', 'historic-process-instances', 'procForecast']],
  ['单据', 'Document', ['billmanage', 'rbsm/api/bill']]
];

// The same business vocabulary drives run discovery and local catalog search.
const terms = new Map([
  ...objects.map(([name, keyword, paths]) => [name, [keyword, ...paths]]),
  ['物料', ['material', 'product']],
  ['单据', ['bill', 'document', 'billmanage']],
  ['报销单', ['expense', 'rbsm', 'reimburse', 'billmanage']],
  ['报销', ['expense', 'rbsm', 'reimburse', 'billmanage']],
  ['差旅', ['travel']],
  ['借款', ['loan']],
  ['还款', ['return', 'refund']],
  ['付款', ['pay', 'payment']],
  ['收款', ['rec', 'receipt']],
  ['应收', ['receivable', 'ar']],
  ['应付', ['payable', 'ap']],
  ['审批', ['approve', 'audit', 'task', 'workflow', 'proc']],
  ['审核', ['audit', 'approve']],
  ['退回', ['reject', 'return', 'withdraw']],
  ['驳回', ['reject', 'return']],
  ['状态', ['status', 'state', 'stop', 'enable', 'disable', 'hiden']],
  ['修改', ['update', 'modify', 'change', 'save', 'edit']],
  ['更新', ['update', 'modify', 'save']],
  ['启用', ['enable', 'unstop', 'activate']],
  ['停用', ['disable', 'stop', 'deactivate']],
  ['删除', ['delete', 'remove']],
  ['银行', ['bank', 'financial']],
  ['组织', ['org', 'orgunit', 'dept']],
  ['历史', ['historic', 'history']],
  ['预测', ['forecast', 'predict']],
  ['批量', ['batch', 'bulk']],
  ['详情', ['detail', 'getbyid', 'querybyid', '明细']],
  ['明细', ['detail', '详情']],
  ['树', ['tree']],
  ['启停', ['enable', 'disable', 'hiden', 'status']],
  ['列表', ['list', 'page', 'query']],
  ['查询', ['query', 'inquiry', 'list', 'get', 'search']]
]);
const splitTerm = new RegExp('(' + [...terms.keys()].sort((a, b) => b.length - a.length).join('|') + ')');
const normalize = value => value.toLowerCase().replace(/\s+/g, '');
const indexes = new WeakMap();

// Snapshots are replaced, not mutated, on sync/index. Cache postings only for
// the bounded vocabulary, never arbitrary user keywords or business values.
function indexFor(catalog, granted) {
  let index = indexes.get(catalog);
  if (!index) {
    index = {};
    indexes.set(catalog, index);
  }
  // Most lookups require a grant. Leave the larger documentation-only
  // partition cold until a caller asks to include it.
  if (!index[granted]) {
    const entries = [];
    for (const row of catalog.items) {
      if (Boolean(row.grants.length) !== granted) continue;
      entries.push({ row, title: normalize(row.name || ''), id: String(row.apiId).toLowerCase(),
        groups: normalize(row.groups.flat().join('|')),
        paths: row.grants.map(g => normalize(g.path || '')),
        copy: /_copy\b/i.test(row.name || '') });
    }
    index[granted] = { entries, postings: new Map() };
  }
  return index[granted];
}

function posting({ entries, postings }, word, application) {
  const aliases = terms.get(word);
  if (!application && postings.has(word)) return postings.get(word);
  const variants = aliases ? [...new Set([word, ...aliases.map(normalize)])] : [word];
  const hits = new Map();
  for (const entry of entries) {
    // A complete /vendor/ segment is stronger than /vendorclassification/.
    let title = 0, route = 0;
    for (const variant of variants) {
      if (entry.title.includes(variant)) title = 2;
      for (let i = 0; i < entry.paths.length && route < 3; i++) {
        if (application && entry.row.grants[i].application !== application) continue;
        const path = entry.paths[i];
        if (path.includes(variant)) route = (path + '/').includes('/' + variant + '/') ? 3 : 2;
      }
    }
    if (title || route) hits.set(entry, title + route);
    else if (variants.some(v => entry.groups.includes(v) || entry.id.includes(v))) hits.set(entry, 1);
  }
  if (aliases && !application) postings.set(word, hits);
  return hits;
}

function find(catalog, { keyword = '', granted, application, apiId, kind, method, published, offset = 0, limit = 20 }) {
  const requireGrant = granted ?? (application ? true : undefined);
  const words = [...new Set(keyword.toLowerCase().split(/\s+/).flatMap(word => word.split(splitTerm)).filter(Boolean))];
  const exact = normalize(keyword);
  // A read-oriented search should not suggest deleting the object ahead
  // of a query, even when the only matching query is a copy.
  const preferReads = !kind && /银行|列表|查询|详情|明细|bank|detail|list|query/.test(exact) &&
    !/删除|保存|修改|更新|新增|启用|停用|审批|退回|delete|save|update|approve/.test(exact);
  const items = [];
  const partitions = requireGrant === undefined || (application && !requireGrant) ? [true, false] : [requireGrant];
  for (const hasGrant of partitions) {
    const index = indexFor(catalog, hasGrant);
    const lists = words.map(word => posting(index, word, application)).sort((a, b) => a.size - b.size);
    for (const entry of lists.length ? lists[0].keys() : index.entries) {
      const { row } = entry;
      if (apiId && row.apiId !== apiId) continue;
      if (kind && row.contract?.kind !== kind) continue;
      if (method && row.contract?.method !== method) continue;
      if (published !== undefined && row.contract?.published !== published) continue;
      if (!lists.every(list => list.has(entry))) continue;
      if (application && row.grants.some(g => g.application === application) !== requireGrant) continue;
      const priority = exact && (exact === entry.id || exact === entry.title || entry.paths.some(
        (path, i) => path === exact && (!application || row.grants[i].application === application)));
      const score = lists.reduce((sum, list) => sum + list.get(entry), 0);
      const mutation = preferReads && (row.contract?.kind ?? classify(row)) === 'write';
      items.push({ row, priority, mutation, score, copy: entry.copy, hasGrant });
    }
  }
  items.sort((a, b) => b.priority - a.priority || a.mutation - b.mutation ||
    a.copy - b.copy || b.hasGrant - a.hasGrant || b.score - a.score);
  return { ...catalog.summary, matched: items.length, offset, items: items.slice(offset, offset + limit).map(hit => hit.row) };
}

module.exports = { objects, find };
