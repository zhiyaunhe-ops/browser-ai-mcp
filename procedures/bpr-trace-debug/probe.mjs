export async function probe({ task, page, input, kitUrl = '../../scripts/yonbip-ego-kit.mjs' }) {
  const { reportId, traceId } = input || {};
  if (typeof reportId !== 'string' || !/^[\w-]{6,64}$/.test(reportId) ||
      typeof traceId !== 'string' || !/^(?:[\da-f]{16}|[\da-f]{32})$/i.test(traceId)) {
    throw new Error('Supply reportId and the exact traceId');
  }
  const tenant = await page.evaluate(async () => (await window.diworkContext?.())?.tenantid);
  if (!tenant) throw new Error('Start on the signed-in workbench tab');
  const origin = 'https://global-ymc.yonyoucloud.com';
  const path = '/iuap-ymc-server/proxy/server/share/view/' + reportId;
  async function findReport() {
    for (const tab of await task.pages()) {
      const u = new URL(await tab.url());
      if (u.origin === origin && u.pathname === path) return tab;
    }
  }
  let report = await findReport();
  if (!report) {
    const ready = await page.evaluate(id => {
      const copy = document.querySelector('[data-action="copy-id"]');
      return copy?.parentElement.innerText.trim().split(/\s+/).at(-1) === id &&
        Boolean(document.querySelector('[data-action="open-bpr"]')?.offsetWidth);
    }, reportId);
    if (!ready) throw new Error('Open the matching BPR report in this workspace first');
    await page.click('loc=css:[data-action="open-bpr"]');
    report = await findReport();
    if (!report) throw new Error('BPR tab not yet available; check the original report');
  }
  const kit = await import(kitUrl);
  const loaded = await kit.waitForCondition(report, () => !!window.pageData?.bprBaseInfo, null, { timeout: 12000 });
  if (!loaded) throw new Error('Report unavailable or still generating');
  return report.evaluate(({ origin, path, tenant, reportId, traceId }) => {
    const data = window.pageData;
    const info = data?.bprBaseInfo;
    if (location.origin !== origin || location.pathname !== path ||
        info?.bprId !== reportId || info.ytid !== tenant) throw new Error('Report or tenant mismatch');
    // Some root spans occur only in the detail arrays, not in serviceCalls.
    const spans = new Set([traceId]);
    const calls = [...data.serviceCalls];
    for (const call of calls) {
      if (Array.isArray(call.children)) calls.push(...call.children);
      if (call.traceid === traceId && call.spanid && call.spanid !== '0') spans.add(call.spanid);
    }
    const sql = data.sqlDetailList.filter(row => spans.has(row.spanid));
    const logs = data.errorDetailList.filter(row => spans.has(row.spanid));
    const tables = new Map();
    // Compare report-local wall times without applying the operator's time zone.
    const wallTime = value => Date.parse(value?.replace(/:(\d{3})$/, '.$1').replace(' ', 'T') + 'Z');
    const start = wallTime(info.startTime);
    const day = info.startTime?.slice(0, 10);
    const end = wallTime(info.endTime);
    let first = Infinity;
    const lookups = [];
    for (const row of sql) {
      let at = Date.parse(day + 'T' + row.beginTs + 'Z');
      if (at < start) at += 86400000;
      if (at >= start && at <= end) first = Math.min(first, at);
      const statement = row.sql_text.split('@jdbc:')[0].replace(/\x60/g, '');
      const table = statement.match(/\b(?:FROM|INTO|UPDATE)\s+(?:\w+\.)?(\w+)/i)?.[1]
        ?.replace('_' + tenant, '') || '(other)';
      const count = tables.get(table) || { table, queries: 0, empty: 0, withRows: 0 };
      count.queries++;
      if (String(row.sqlrownum) === '0') count.empty++;
      if (Number(row.sqlrownum) > 0) count.withRows++;
      tables.set(table, count);
      if (table.toLowerCase() !== 'bcdc_plan_data') continue;
      const match = statement.match(/\bWHERE\s+(bill(?:id)?_uniqkey)\s+IN\s*\(\s*'([a-f0-9]{32})'\s*\)/i);
      if (match) lookups.push({ spanId: row.spanid, column: match[1], key: match[2], rows: row.sqlrownum });
    }
    const exceptions = [];
    for (const row of logs) {
      const stack = row.codeStack || '';
      const method = stack.match(/异常方法[：:]\s*([\w$]+)/)?.[1];
      const type = stack.match(/\b(\w+Exception)\b/)?.[1];
      if (method || type) exceptions.push({ spanId: row.spanid, type, method,
        line: stack.match(/异常行数[：:]\s*(\d+)/)?.[1] });
    }
    return { reportId, traceId, found: sql.length + logs.length > 0,
      firstSqlAtSeconds: Number.isFinite(first) ? (first - start) / 1000 : null,
      sqlCount: sql.length, logCount: logs.length, lookups: lookups.slice(0, 20),
      exceptions: exceptions.slice(0, 10), tables: [...tables.values()].slice(0, 30),
      truncated: tables.size > 30 || lookups.length > 20 || exceptions.length > 10 };
  }, { origin, path, tenant, reportId, traceId });
}
