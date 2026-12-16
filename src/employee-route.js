'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

function invalidSnapshot(message, code = 'EMPLOYEE_ROUTE_SNAPSHOT_INVALID') {
  return Object.assign(new Error(message), { code, executionStarted: false });
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// This is recorded menu metadata, never evidence of the current user's permissions.
function lookupRoute(snapshot, target) {
  if (typeof target !== 'string' || !target.trim()) {
    throw Object.assign(new Error('employeeRoute must be an exact menu name or transaction identifier.'),
      { code: 'INVALID_ARGUMENT', executionStarted: false });
  }
  if (!record(snapshot) || !record(snapshot.menu) || !Array.isArray(snapshot.menu.items) ||
      !snapshot.menu.items.every(record) || !record(snapshot.vpa) || !record(snapshot.vpa.byBill) ||
      !Object.values(snapshot.vpa.byBill).every(group => record(group) &&
        (group.rows === undefined || (Array.isArray(group.rows) && group.rows.every(record))))) {
    throw invalidSnapshot('The configured snapshot must contain menu.items and vpa.byBill with transaction rows. Refresh the external snapshot; no browser operation was started.');
  }
  const key = target.trim().toLowerCase();
  const matches = value => ['string', 'number'].includes(typeof value) && String(value).trim().toLowerCase() === key;
  const menus = snapshot.menu.items.filter(menu => [menu.nameZh, menu.nameEn, menu.serviceCode].some(matches));
  const transactions = Object.entries(snapshot.vpa.byBill).flatMap(([bill, group]) =>
    (group.rows || []).filter(transaction => [transaction.bustypename, transaction.bustypecode, transaction.bustype].some(matches) ||
      (transaction.isPublish === 1 && menus.some(menu => menu.serviceCode && menu.serviceCode === transaction.servicecode)))
      .map(transaction => ({ bill, id: transaction.bustype, name: transaction.bustypename,
        code: transaction.bustypecode, published: transaction.isPublish, serviceCode: transaction.servicecode })));
  return { target: target.trim(), source: 'configured_snapshot', liveVerified: false,
    menuSnapshotAt: snapshot.menu.capturedAt ?? null, transactionSnapshotAt: snapshot.vpa.capturedAt ?? null,
    menus, transactions,
    next: '此结果只反映快照元数据，不证明当前账号权限或业务已验收。只从目标角色真实菜单进入；交易类型不等于菜单，父目录不等于叶节点，未收录不等于不存在。不要拼接服务 ID。打开后核对活动页签、交易类型和目标单号；不匹配时保留目标，不能用相邻业务代替。' };
}

async function readEmployeeRoute(snapshotPath, target) {
  if (typeof snapshotPath !== 'string' || !path.isAbsolute(snapshotPath)) {
    throw invalidSnapshot('BROWSER_AI_ASP_MENU_SNAPSHOT must point to an absolute JSON file outside the source checkout.');
  }
  let source;
  try { source = await fs.readFile(snapshotPath, 'utf8'); }
  catch {
    throw invalidSnapshot('The configured employee-route snapshot cannot be read. Check BROWSER_AI_ASP_MENU_SNAPSHOT or omit employeeRoute.',
      'EMPLOYEE_ROUTE_SNAPSHOT_UNAVAILABLE');
  }
  let snapshot;
  try { snapshot = JSON.parse(source.replace(/^\uFEFF/, '')); }
  catch { throw invalidSnapshot('The configured employee-route snapshot must contain valid JSON.'); }
  return lookupRoute(snapshot, target);
}

module.exports = { lookupRoute, readEmployeeRoute };
