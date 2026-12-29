'use strict';

const fail = (code, message) => Object.assign(new Error(message), { code });
function at(value, key) {
  return key.split('.').reduce((obj, part) =>
    obj != null && Object.hasOwn(obj, part) ? obj[part] : undefined, value);
}

// Look at the actual response, including sparse child tables. An ID, a
// "default bank" flag or an empty child row is not evidence of bank details.
function bankFilter(source) {
  const seen = new Set();
  const matched = new Set();
  function inspect(row, prefix = '') {
    if (Array.isArray(row)) return row.some(child => inspect(child, prefix));
    if (!row || typeof row !== 'object') return false;
    return Object.entries(row).some(([key, value]) => {
      const path = prefix + key;
      const field = key.replaceAll('_', '').toLowerCase();
      if (/^(?:(?:cust(?:omer)?|supplier|open)?bank(?:name|account(?:no|number)?|acc(?:no|num)?|no|accounts|info)?|开户行|银行名称|银行账号|银行账户)$/.test(field) ||
          (/bank|银行/i.test(prefix) && /^(?:account(?:no|number)?|accno|账号|开户行名称)$/.test(field))) {
        seen.add(path);
        if ((typeof value === 'string' && value.trim()) || (typeof value === 'number' && value > 0)) {
          matched.add(path);
          return true;
        }
      }
      return inspect(value, path + '.');
    });
  }
  const rows = source.filter(row => inspect(row));
  return { rows, filter: { scanned: source.length, matchedBy: [...matched],
    status: rows.length ? 'matched' : !source.length ? 'empty_page' : seen.size ? 'no_match_on_page' : 'bank_fields_not_returned' } };
}

function recordsAt(data, rowsAt) {
  const target = rowsAt ? at(data, rowsAt) : data;
  if (target === undefined) throw fail('NCC_API_ROWS_NOT_FOUND', '响应不含 rowsAt 路径。先不传 rowsAt，传 limit:0 查结构。');
  return Array.isArray(target) ? target : target == null ? [] : [target];
}

function project(data, { rowsAt, select, groupBy, bankInfo, offset = 0, limit = 10 }) {
  const records = recordsAt(data, rowsAt);
  const { rows: source, filter } = bankInfo ? bankFilter(records) : { rows: records };
  let list = source;
  if (groupBy) {
    const counts = new Map();
    for (const row of source) {
      const value = at(row, groupBy);
      if (value === undefined || (value !== null && typeof value === 'object')) {
        throw fail('NCC_API_FIELD_NOT_FOUND', 'groupBy 必须是每条记录都存在的单值字段。');
      }
      counts.set(value, (counts.get(value) || 0) + 1);
    }
    list = Array.from(counts, ([value, count]) => ({ value, count }));
  }
  const sample = list[offset] ?? list[0];
  const columns = sample && typeof sample === 'object' ? Object.keys(sample) : [];
  const result = { count: source.length, ...(groupBy ? { groupBy, groups: list.length } : {}), offset, rows: [] };
  if (filter) result.bankInfo = filter;
  if (!limit) {
    result.columns = columns.slice(0, 200);
    result.nested = Object.fromEntries(result.columns.flatMap(key => {
      const value = sample[key];
      if (!value || typeof value !== 'object') return [];
      const row = Array.isArray(value) ? value[0] : value;
      return [[key, { ...(Array.isArray(value) ? { count: value.length } : {}),
        columns: row && typeof row === 'object' ? Object.keys(row).slice(0, 80) : [] }]];
    }));
  }
  const missing = new Map();
  let remaining = 12000;
  for (const row of list.slice(offset, offset + limit)) {
    const item = select ? Object.fromEntries(select.map(key => [key, at(row, key)])) : row;
    const absent = select ? Object.keys(item).filter(key => item[key] === undefined) : [];
    for (const key of absent) {
      // Validate against the upstream response, not just the requested slice.
      if (!missing.has(key) && !list.some(record => at(record, key) !== undefined)) {
        throw fail('NCC_API_FIELD_NOT_FOUND', `本次响应中没有字段 ${key}。用 limit:0 查看首行字段和子表结构。`);
      }
      item[key] = null;
    }
    remaining -= JSON.stringify(item).length + 1;
    if (remaining < 0) {
      if (!result.rows.length) throw fail('NCC_API_ROW_TOO_LARGE', '单行过长，请用 select 选取字段或 rowsAt 定位子表。');
      break;
    }
    result.rows.push(item);
    for (const key of absent) missing.set(key, (missing.get(key) || 0) + 1);
  }
  if (missing.size) result.missingCounts = Object.fromEntries(missing);
  if (limit && offset + result.rows.length < list.length) result.nextOffset = offset + result.rows.length;
  return result;
}

module.exports = { project, recordsAt, at };
