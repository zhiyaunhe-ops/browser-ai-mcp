'use strict';

// Project only the requested readback. This never creates an observation or
// changes run acceptance. In particular, opening a record is still execute.
const remedies = {
  menu_not_visible: '核实当前员工菜单全名和可见性。',
  ambiguous_menu: '先确认唯一菜单叶节点。',
  target_list_not_confirmed: '核对实际活动页签与目标交易，不改查相邻菜单。',
  bill_not_visible: '当前可见行未匹配。核对组织、日期筛选和分页，不能判定单据不存在。',
  ambiguous_bill: '同号多行，先核对交易类型及单据归属。',
  detail_not_confirmed: '已点击，先只读检查当前详情，不重复点击。',
};

// Keep explicit control identifiers from the original question even if the
// caller omitted them from headerFields. They request metadata, never values.
function stateKeys(goal) {
  const words = goal.match(/[A-Za-z][A-Za-z0-9_]*/g) || [];
  return [...new Set(words.filter(key => /^[A-Za-z]\w*__[A-Za-z]\w*$/.test(key) ||
    /^(?:vdef|ndefnum)\d+$/.test(key)))];
}

function lookupView(execution, run, result) {
  if (!execution.mdfLookup || execution.sequence !== run.sequence) return {};
  const { state, args, executionId, runId } = execution;
  const scope = 'document_readback';
  if (state === 'queued' || state === 'running') {
    return { lookup: { scope, nextAction: 'run_get', arguments: { runId, executionId, view: 'status', waitMs: 4000 } } };
  }
  if (state !== 'succeeded' || run.state === 'needs_verification' || run.outcome) return {};
  const incomplete = (missing, guidance) => ({
    lookup: { scope, goalSatisfied: false, missing, nextAction: 'check_missing', guidance }
  });
  if (result?.truncated) return incomplete(['result'], '读取原执行的完整回执，不重放操作。');
  if (!result?.ok) {
    const reason = result?.error || 'lookup_failed';
    return incomplete([reason], remedies[reason] || '检查当前页面和原执行错误，不重放。');
  }
  const m = result.mdf;
  const fields = m?.fields;
  const code = args.billCode;
  if (args.employee && (!result.workbench || result.workbench.admin !== false ||
      result.workbench.tenantId !== args.employee.tenantId || result.workbench.serviceCode !== m?.service)) {
    return incomplete(['workbench'], '员工身份或工作台入口未核实，不能作为员工查单结果。');
  }
  if (!m?.available || !fields || fields.code?.value !== code || fields.code.display !== code ||
      result.code !== code || (args.serviceCode && m.service !== args.serviceCode)) {
    return incomplete(['identity'], '单号或菜单未核实，不能引用其他记录。');
  }
  const verified = { billCode: code, template: m.template, transaction: m.transaction,
    date: fields.vouchdate?.display, status: m.statusText, mode: m.mode };
  const missing = [];
  const notRendered = [];
  const requested = new Set((args.headerFields || []).map(key => key.replace(m.billNo + '|', '')));
  for (const key of args.stateKeys || []) requested.add(key);
  for (const key of requested) {
    const field = fields[key];
    if (!field || field.ambiguous || typeof field.rendered !== 'boolean') {
      missing.push(key);
      continue;
    }
    if (!field.rendered) notRendered.push(key);
    if (!field.caption) missing.push(key + '.caption');
    if (field.rendered && !field.stateOnly && field.display == null) missing.push(key + '.display');
    if (field.required == null) missing.push(key + '.required');
  }
  if (args.gridField && !Number.isInteger(m.rowCount)) missing.push(args.gridField + '.rowCount');
  if (requested.has('nsummny') && fields.nsummny) {
    const amount = fields.nsummny;
    if (amount.rendered && amount.display && amount.display !== '--') verified.amount = amount.display;
    else missing.push('nsummny.amount');
  }
  if (!verified.template) missing.push('template');
  if (!verified.date || verified.date === '--') missing.push('vouchdate');
  if (!verified.status) missing.push('statusText');
  const labels = args.headerLabels || [];
  const gaps = [];
  for (const label of new Set(labels)) {
    const match = m.labelMatches?.[label];
    if (match?.status === 'matched' && fields[match.key]?.display != null) continue;
    // No unique rendered match is useful evidence, not a verified field value.
    if (['not_visible', 'hidden', 'ambiguous'].includes(match?.status)) gaps.push(label);
    else missing.push(label);
  }
  const reportGap = gaps.length && !missing.length && !run.criteria?.length;
  missing.push(...gaps);
  const lookup = { scope, goalSatisfied: missing.length === 0, verified, missing, notRendered };
  if (reportGap) {
    return { lookup: { ...lookup, nextAction: 'report_gap',
      guidance: '本页只读核对已结束，直接附 runId、executionId 答复，无需 run_finish。单号、模板、日期和状态见 verified。labelMatches 是本次活动页签全部 MDF 表头标签的 DOM 精确计数（visibleCount 可见、hiddenCount 隐藏）。报告已匹配的显示值及隐藏、未见或重名的缺口，不拿近似字段代替，不必重数或探隐藏值。' } };
  }
  if (missing.length) {
    return { lookup: { ...lookup, nextAction: 'check_missing', guidance: '只补所问的缺项，先读当前详情，不重新导航。' } };
  }
  if (run.criteria?.length) {
    return { lookup: { ...lookup, nextAction: 'observe',
      guidance: '查单结果已返回。已登记的验收条件仍需独立 observe，路径相对观察结果，如 mdf.fields.code.value。' } };
  }
  if (!requested.size && !labels.length) {
    return { lookup: { ...lookup, scope: 'document_identity', nextAction: 'compare_fields',
      guidance: '只核实了单据基本信息。若还问字段，直接 observe 当前详情，传 mdf.headerLabels 数组按页面标签查找，不重开单据。' } };
  }
  return { lookup: { ...lookup, nextAction: 'answer',
    guidance: '仅限本次查单。按标签查找见 result.mdf.labelMatches；字段见 fields 中的 pageLabel、display、rendered、required。未显示不代表值为空。若已覆盖所问，直接附 runId、executionId 答复，无需 run_finish。不能据此判定保存校验或审批通过。' } };
}

// A receipt answers just the requested readback, never the whole business task.
// Prefer page text over model captions; do not project raw values into a reply.
function queryReceipt(run, executions, view) {
  const lookup = view?.lookup;
  if (!['answer', 'report_gap'].includes(lookup?.nextAction) ||
      run.state !== 'active' || run.criteria.length || run.feedback || run.continuedFromRunId ||
      run.sequence !== view.sequence) return;
  const last = executions.at(-1);
  if (!last?.mdfLookup || last.executionId !== view.executionId || !last.executionStopped) return;
  const prior = executions.slice(0, -1);
  // A stopped read error can be followed by a fresh observation. An unknown
  // outcome or a previous execute must never be finalized by a display query.
  if (prior.some(e => e.purpose !== 'observe' || !e.executionStopped ||
      !['succeeded', 'failed'].includes(e.state)) ||
      (prior.length && prior.at(-1).state !== 'succeeded')) return;

  const mdf = view.result.mdf;
  const fields = [];
  const included = new Set();
  for (const [label, match] of Object.entries(mdf.labelMatches || {})) {
    const { status, visibleCount, hiddenCount, key, variants } = match;
    fields.push({ label, status, visibleCount, hiddenCount, ...(variants ? { variants } : {}),
      ...(status === 'matched' ? { display: mdf.fields[key].display } : {}) });
    if (key) included.add(key);
  }
  for (const key of [...(last.args.headerFields || []), ...(last.args.stateKeys || [])]) {
    const id = key.replace(mdf.billNo + '|', '');
    if (included.has(id)) continue;
    const field = mdf.fields[id];
    fields.push({ key: id, label: field.pageLabel || field.caption, rendered: field.rendered,
      required: field.required, ...(field.rendered && !field.stateOnly ? { display: field.display } : {}) });
    included.add(id);
  }
  return { scope: 'document_readback', state: lookup.missing.length ? 'answered_with_gaps' : 'answered',
    ...(view.result.workbench ? { workbench: view.result.workbench } : {}),
    runId: run.runId, executionId: last.executionId, document: lookup.verified, fields,
    ...(last.args.gridField ? { gridField: last.args.gridField, rowCount: mdf.rowCount } : {}),
    missing: lookup.missing, finishRequired: false };
}

module.exports = { lookupView, stateKeys, queryReceipt };
