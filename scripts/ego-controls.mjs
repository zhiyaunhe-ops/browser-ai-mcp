import { setTimeout as delay } from 'node:timers/promises';

// Runs inside the page. Reject ambiguous targets rather than clicking the first.
function inspect({ selector, action, expected, hidden }) {
  const nodes = [...document.querySelectorAll(selector)];
  const matches = nodes.filter(el => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return rect.width && rect.height && style.visibility === 'visible' && style.opacity !== '0';
  });
  if (hidden) return matches.length ? null : { visible: false };
  if (!matches.length) return null;
  if (matches.length > 1 || (action && nodes.length > 1)) return { ambiguous: true };
  const el = matches[0];
  if (action && (el.matches(':disabled') || el.closest('[aria-disabled=true],[inert]'))) return null;
  if (action === 'fill' && el.readOnly) return null;
  if (action) {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (!el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) return null;
  }
  const value = String('value' in el ? el.value : el.textContent.trim());
  if (expected !== undefined && value !== expected) return null;
  return { visible: true, ...(!action && el.type !== 'password' ? { value: value.slice(0, 256) } : {}) };
}

export function bindControls(page) {
  let step = 0;
  async function perform(method, selector, options = {}, text) {
    const label = 'ui.' + method + ' step ' + (++step) + ' ' + selector;
    const { timeoutMs = 8000, hidden = false, value } = options;
    const deadline = Date.now() + timeoutMs;
    async function wait(condition) {
      for (;;) {
        const result = await page.evaluate(inspect, { selector, ...condition });
        if (result?.ambiguous) throw new Error('ambiguous selector');
        if (result) return result;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(condition.expected !== undefined ? 'value not confirmed' : 'target not ready');
        await delay(Math.min(80, remaining));
      }
    }
    try {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('invalid timeoutMs');
      if (method === 'waitFor') return await wait({ hidden, expected: value == null ? undefined : String(value) });
      await wait({ action: method });
      // Retry only observations, never dispatch the action twice.
      if (method === 'click') return await page.click(selector);
      await page.fill(selector, text);
      await wait({ expected: text });
      return { ok: true };
    } catch (error) {
      error.message = label + ': ' + error.message;
      throw error;
    }
  }
  const ui = {
    click: (selector, options) => perform('click', selector, options),
    fill: (selector, value, options) => perform('fill', selector, options, String(value)),
    waitFor: (selector, options) => perform('waitFor', selector, options)
  };
  const kit = new URL('./yonbip-ego-kit.mjs', import.meta.url);
  kit.search = new URL(import.meta.url).search;
  const bip = {};
  for (const method of ['runSteps', 'inspectPageCompact', 'inspectFormCompact', 'openService', 'inspectEmployee', 'openMenu', 'openBill',
    'openExpenseMenuAndNew', 'setHeaderField', 'pickRefer', 'fillGridCell', 'saveAndReadback', 'reopenDraft']) {
    bip[method] = async (...args) => (await import(kit.href))[method](page, ...args);
  }
  return { ui, bip };
}
