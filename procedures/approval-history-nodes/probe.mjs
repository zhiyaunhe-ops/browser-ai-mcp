export async function probe({ page, input }) {
  if (typeof input?.businessKey !== 'string' || !input.businessKey.trim()) throw new Error('Supply the target businessKey');
  return page.evaluate(async ({ businessKey }) => {
    const response = await fetch("/iuap-apcom-workflownew/approve-component/api/v1/approve/load", {
      method: 'POST', headers: { 'Content-Type': 'application/json', tenantappsource: 'RBSM' },
      credentials: 'same-origin', body: JSON.stringify({ businessKey, inWorkbench: true })
    });
    if (!response.ok) throw new Error('Approval history HTTP ' + response.status);
    const reply = await response.json();
    if (reply.errcode != null && String(reply.errcode) !== '0') throw new Error('Approval history business error');
    const history = reply.data?.["historicActivityInstances"];
    if (!Array.isArray(history)) throw new Error('Missing approval history');
    const nodes = history.map(row => row?.["activityName"]);
    if (nodes.some(name => typeof name !== 'string')) throw new Error('Missing approval node name');
    return { businessKey, nodes };
  }, { businessKey: input.businessKey });
}
