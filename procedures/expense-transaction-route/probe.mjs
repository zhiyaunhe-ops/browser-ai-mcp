export async function probe({ page, input }) {
  const { target } = input || {};
  if (typeof target !== 'string' || !target.trim()) throw new Error('Supply an exact name, transaction ID or code');
  return page.evaluate(async target => {
    // This lookup endpoint uses POST for a read. Do not create a bill or switch accounts.
    const response = await fetch('/yonbip-fi-expsrbsm/vpa/billType/bustypes?billType=znbzbx_expensebill', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      credentials: 'same-origin', redirect: 'error'
    });
    if (!response.ok) throw new Error('Transaction catalog HTTP ' + response.status);
    const body = await response.json();
    const rows = body?.data?.list ?? body?.data?.recordList;
    if (String(body?.code) !== '200' || !Array.isArray(rows)) throw new Error('Transaction catalog unavailable');
    const matches = rows.filter(row => {
      const item = row.businessData;
      return item?.pk_billtype === 'znbzbx_expensebill' &&
        [row.name, item.bustypename, item.bustype, item.bustypecode, item.servicecode].includes(target);
    });
    if (matches.length !== 1) return { status: matches.length ? 'ambiguous' : 'not_found', count: matches.length };
    const item = matches[0].businessData;
    if (!item.bustype || !item.servicecode) throw new Error('Missing transaction or service identity');
    return { status: 'identified', transactionId: item.bustype, transactionCode: item.bustypecode,
      name: item.bustypename, serviceCode: item.servicecode, published: item.isPublish === 1 };
  }, target.trim());
}
