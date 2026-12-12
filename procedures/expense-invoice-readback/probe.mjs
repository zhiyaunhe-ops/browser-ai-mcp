export async function probe({ page, input }) {
  const { id, code, serviceCode, billnum, expected, detailId, invoiceNo } = input || {};
  const text = value => typeof value === 'string' && value.trim() !== '';
  if (![id, code, serviceCode, billnum].every(text)) throw new Error('Supply id, code, serviceCode and billnum');
  if (!expected || !Object.keys(expected).length) throw new Error('Supply expected header, expense or invoice fields');
  for (const [scope, fields] of Object.entries(expected)) {
    if (!['header', 'expense', 'invoice'].includes(scope) || !fields || typeof fields !== 'object' ||
        Array.isArray(fields) || !Object.keys(fields).length || Object.entries(fields).some(([name, value]) =>
          !text(name) || (value !== null && !['string', 'number', 'boolean'].includes(typeof value)))) {
      throw new Error('Supply nonempty scalar expectations per scope');
    }
  }
  if (expected.invoice && !text(invoiceNo)) throw new Error('Supply invoiceNo for the intended invoice');
  if (detailId !== undefined && !text(detailId)) throw new Error('Invalid detailId');
  return page.evaluate(async ({ id, code, serviceCode, billnum, expected, invoiceNo, detailId }) => {
    const query = new URLSearchParams({ id, billnum, serviceCode, terminalType: '1' });
    const response = await fetch('/yonbip-fi-expsrbsm/bill/detail?' + query, {
      credentials: 'same-origin', redirect: 'error'
    });
    if (!response.ok) throw new Error('Detail HTTP ' + response.status);
    const payload = await response.json();
    const bill = payload?.data;
    if (String(payload?.code) !== '200' || !bill || String(bill.id) !== id || bill.code !== code) {
      throw new Error('Expense identity or service status mismatch');
    }
    function unique(rows, select, scope) {
      const hits = Array.isArray(rows) ? rows.filter(select) : [];
      if (hits.length !== 1) throw new Error(scope + ' not uniquely identified');
      return hits[0];
    }
    const records = { header: bill };
    if (expected.expense) records.expense = unique(bill.expensebillbs,
      row => detailId === undefined || String(row.id) === detailId, 'Expense line');
    if (expected.invoice) records.invoice = unique(bill.expinvoicedetails,
      row => row.vinvoiceno === invoiceNo, 'Invoice');
    const fields = {};
    let matches = true;
    for (const [scope, checks] of Object.entries(expected)) {
      const record = records[scope];
      fields[scope] = Object.fromEntries(Object.entries(checks).map(([name, wanted]) => {
        const actual = record[name];
        const observed = Object.hasOwn(record, name) && (actual === null || ['string', 'boolean', 'number'].includes(typeof actual));
        const equal = observed && actual === wanted;
        if (!equal) matches = false;
        return [name, { observed, matches: equal, ...(observed ? { value: actual } : {}) }];
      }));
    }
    return { id, code, matches, fields, ...(expected.invoice ? { invoiceNo } : {}),
      ...(expected.expense ? { detailId: records.expense.id } : {}) };
  }, { id, code, serviceCode, billnum, expected, invoiceNo, detailId });
}
