import { ensureNcCloudUrl, inspectPage, openNode } from './ncc-core.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const nodes = { ap: '20080EPG', ar: '20060EPG' };
const modes = { summary: '汇总查询', detail: '明细查询' };

// Check the selected reference and committed date range, not just the text
// being edited. NC's summary and detail tabs share the same page code.
function panel({ app, organization, from, through, mode }) {
  const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
  const visible = n => n.getClientRects().length && n.ownerDocument.defaultView.getComputedStyle(n).visibility === 'visible';
  const [frame, duplicate] = [...root.querySelectorAll('#mainiframe')].filter(visible);
  const doc = frame?.contentDocument;
  const nodeKey = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
  if (duplicate || !nodeKey?.startsWith(app + '-') || !doc?.location.pathname.endsWith('/agiotage/sumqueryApply/index.html')) {
    return { reason: 'wrong_node' };
  }
  function stateOf(el, key) {
    let fiber = el?.[Object.keys(el || {}).find(k => k.startsWith('__reactInternal') || k.startsWith('__reactFiber'))];
    while (fiber && !fiber.stateNode?.state?.[key]) fiber = fiber.return;
    return fiber?.stateNode?.state;
  }
  const box = doc.querySelector('.contions-box');
  const state = stateOf(box, 'sumQueryCons');
  const conditions = state?.mainData;
  if (!conditions) return { reason: 'filters_not_ready' };
  const control = box.querySelector('.finance input');
  const selected = stateOf(control, 'selectedValues')?.selectedValues;
  const [unit, extra] = selected?.values ? [...selected.values()] : [];
  const bound = !!unit?.refpk && !extra && unit.refcode === organization && conditions.busiType?.value === unit.refpk;
  const date = v => typeof v === 'string' ? v.slice(0, 10) : v?.format?.('YYYY-MM-DD');
  const range = data => date(data.value?.[0]) === from && date(data.value?.[1]) === through;
  const scoped = data => data.busiType?.value === unit?.refpk && range(data) &&
    data.queryType?.display === mode && data.currType?.value === 'org';
  const hasValue = field => field?.value != null && field.value !== '';
  const filtered = data => ['agiotageType', 'm_sDjlx', 'm_sCurrency', 'm_sDjbhBeg', 'm_sDjbhEnd', 'm_sMaxYbje', 'm_sMinYbje']
    .some(key => hasValue(data[key])) || [data.m_sKsbm].flat().some(hasValue);
  const notices = [...doc.querySelectorAll('.toast-zijinyun-project .toast-modal')].filter(visible);
  const feedback = notices.length === 1 ? notices[0].innerText.trim() : '';
  const resources = doc.defaultView.performance.getEntriesByType('resource');
  const response = resources.filter(r => r.name.split('?')[0].endsWith('/onhisrecord.do')).at(-1);
  // The detail grid is populated independently. sumQueryCons is empty
  // when the first lookup on a fresh page requests detail.
  const queried = mode === '明细查询' ? Array.isArray(state.detailTableData?.showData)
    : scoped(state.sumQueryCons) && !filtered(state.sumQueryCons);
  return { nodeKey, frames: root === document ? ['#mainiframe'] : ['#forwardFrame', '#mainiframe'],
    blank: !conditions.busiType?.value && !control?.value && control?.placeholder === '财务组织',
    focused: doc.activeElement === control, bound, datesMatch: range(conditions), mode: conditions.queryType?.display,
    otherFilter: filtered(conditions) || (!!unit && conditions.currType?.value !== 'org'),
    ready: bound && scoped(conditions), queried: bound && queried,
    lastQuery: response && doc.defaultView.performance.timeOrigin + response.responseEnd,
    status: response?.responseStatus, notice: notices.length > 0, feedback: feedback.slice(0, 100) };
}

function context(input) {
  return { app: nodes[input.side], mode: modes[input.view], organization: input.organization,
    from: input.from, through: input.through };
}

export async function readFx(page, input) {
  await ensureNcCloudUrl(page, input.runUrl);
  const form = await page.evaluate(panel, context(input));
  if (form.reason || form.otherFilter || !form.ready || !form.queried || !form.lastQuery || form.status !== 200 ||
      (input.queryStamp && input.queryStamp !== form.lastQuery)) {
    return { ok: false, verified: false, reason: form.reason || 'unconfirmed_query_scope' };
  }
  const view = await inspectPage(page, { runUrl: input.runUrl, maxRows: input.maxRows || 5 });
  if (!view.ok || view.nodeKey !== form.nodeKey) return { ok: false, verified: false, reason: 'page_changed' };
  const table = view.tables[0];
  const noMatches = /未查询[出到]符合条件的数据/.test(form.feedback);
  const confirmedEmpty = noMatches || (!form.notice && input.queryStamp && input.confirmedEmpty);
  const empty = confirmedEmpty && view.emptyState && table?.visibleRows === 0;
  // A blank grid alone may be the initial state, an expired toast, or a
  // failed request. Never turn it into a zero balance or a count of zero.
  const verified = empty || (table?.visibleRows > 0 && (!form.notice || /查询成功/.test(form.feedback)));
  return { ok: verified, verified, source: 'web', nodeKey: form.nodeKey,
    organization: input.organization, from: input.from, through: input.through, view: input.view,
    ...(verified ? { queryStamp: form.lastQuery, total: empty ? 0 : view.total, table } : { reason: 'result_unconfirmed' }) };
}

export async function queryFx(page, input, ui) {
  const params = context(input);
  const { runUrl } = input;
  await ensureNcCloudUrl(page, runUrl);
  const read = () => page.evaluate(panel, params);
  let current = await read();
  if (current.reason === 'wrong_node') {
    const target = await openNode(page, { runUrl, appcode: params.app, marker: '.contions-box' });
    if (!target.ok) return target;
    current = await read();
  }
  if (current.reason) return { ok: false, reason: current.reason };
  const frames = current.frames;
  const steps = async (...steps) => {
    const result = await ui.runSteps({ runUrl, frames, steps });
    if (!result.ok) throw new Error(result.error);
  };
  if (current.blank) {
    await steps({ do: 'click', selector: '.contions-box input[placeholder="财务组织"]' });
    if (!(await read()).focused) return { ok: false, reason: 'organization_not_focused' };
    await page.keyboard.insertText(input.organization);
    await steps({ do: 'click', selector: 'tr.wui-table-row .refer-td', text: input.organization });
    await steps({ do: 'waitFor', selector: '.contions-box input.range-input[placeholder="开始"]:enabled' });
    current = await read();
  }
  if (!current.bound || current.otherFilter) return { ok: false, reason: 'check_existing_filters' };
  if (!current.datesMatch) {
    await steps({ do: 'fill', selector: '.contions-box input.range-input[placeholder="开始"]', value: input.from },
      { do: 'fill', selector: '.contions-box input.range-input[placeholder="结束"]', value: input.through });
    current = await read();
  }
  if (!current.bound || !current.datesMatch) return { ok: false, reason: 'check_date_range' };
  if (current.notice) {
    if (!/查询成功|未查询[出到]符合条件的数据/.test(current.feedback)) return { ok: false, reason: 'check_prompt' };
    await steps({ do: 'click', selector: '.toast-modal .custom-btn-before-close .icon-guanbi' },
      { do: 'waitFor', selector: '.toast-modal', hidden: true });
  }
  const before = current.lastQuery || 0;
  const switchView = current.mode !== params.mode;
  if (switchView) {
    if (!Object.values(modes).includes(current.mode)) return { ok: false, reason: 'check_query_type' };
    await steps({ do: 'click', selector: '.contions-box .wui-select-selection-item', text: current.mode },
      { do: 'click', selector: '.wui-select-item-option', text: params.mode });
  }
  const ready = await read();
  if (!ready.ready || ready.otherFilter) return { ok: false, reason: 'check_query_conditions' };
  // Changing modes already issues the history query, even on a fresh page.
  if (!switchView) {
    await steps({ do: 'click', selector: '.contions-box button.clear-btn.button-primary:has(i.icon-chaxun)' });
  }
  const until = Date.now() + 12000;
  do {
    const result = await read();
    if (result.reason || !result.ready) return { ok: false, reason: 'page_changed' };
    if (result.lastQuery > before && result.queried && result.feedback) {
      return readFx(page, { ...input, queryStamp: result.lastQuery });
    }
    await delay(140);
  } while (Date.now() < until);
  return { ok: false, reason: 'result_unconfirmed' };
}
