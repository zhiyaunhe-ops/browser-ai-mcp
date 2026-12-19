import { setTimeout as delay } from 'node:timers/promises';

// Runs inside the page. Reject ambiguous targets rather than clicking the first.
function inspect({ selector, action, expected, hidden, frames = [], origin, text }) {
  if (origin && location.origin !== origin) throw new Error('page left the run origin');
  const visible = el => {
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return rect.width && rect.height && style.visibility === 'visible' && style.opacity !== '0';
  };
  let doc = document;
  const parents = [];
  for (const frameSelector of frames) {
    const found = [...doc.querySelectorAll(frameSelector)].filter(visible);
    if (found.length > 1) return { ambiguous: true };
    if (!found.length) return null;
    parents.push(found[0]);
    doc = found[0].contentDocument;
    if (!doc) throw new Error('expected an accessible same-origin frame');
    if (!doc.body || doc.location.href === 'about:blank' || doc.readyState === 'loading') return null;
  }
  const nodes = [...doc.querySelectorAll(selector)];
  const matches = nodes.filter(el => visible(el) && (text === undefined || el.innerText?.trim() === text));
  const scoped = frames.length > 0 || text !== undefined;
  if (hidden) return matches.length ? null : { visible: false };
  if (!matches.length) return null;
  if (matches.length > 1 || (action && !scoped && nodes.length > 1)) return { ambiguous: true };
  const el = matches[0];
  if (origin && el.type === 'password') throw new Error('use the bound sign-in operation');
  if (action && (el.matches(':disabled') || el.closest('[aria-disabled=true],[inert]'))) return null;
  if (action === 'fill' && el.readOnly) return null;
  if (action) {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (!el.contains(doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) return null;
    // A bare CSS action searches the top document again. Focus the verified
    // control in its frame; real editing and Tab commit the WUI model.
    if (scoped) {
      if (action === 'fill') {
        if (!el.matches('input,textarea')) throw new Error('fill requires an input or textarea');
        el.focus();
        if (doc.activeElement !== el) return null;
        el.select();
        return { focused: true };
      }
      // WUI dropdowns open on mousedown, not an element.click() event.
      // Translate the live hit point through each frame, including borders
      // and scaling. Never click through an overlay in the parent page.
      let x = r.left + r.width / 2;
      let y = r.top + r.height / 2;
      for (const parent of parents.reverse()) {
        const rect = parent.getBoundingClientRect();
        x = rect.left + (x + parent.clientLeft) * rect.width / parent.offsetWidth;
        y = rect.top + (y + parent.clientTop) * rect.height / parent.offsetHeight;
        if (parent.ownerDocument.elementFromPoint(x, y) !== parent) return null;
      }
      return { x, y };
    }
  }
  let value = String('value' in el ? el.value : el.textContent.trim());
  if (origin && el.matches('input[type=checkbox],input[type=radio]')) value = String(el.checked);
  if (origin && !el.matches('input,textarea,select')) value = (el.innerText ?? el.textContent).trim();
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
        const result = await page.evaluate(inspect, { selector, frames: options.frames, origin: options.origin,
          text: options.text, ...condition });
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
      const target = await wait({ action: method });
      // Retry only observations, never dispatch the action twice.
      if (method === 'click') {
        if (target.x === undefined) return await page.click(selector);
        return await page.mouse.click(target.x, target.y, { label: 'Click matched web control' });
      }
      if (target.focused) {
        if (text === '') await page.keyboard.press('Backspace');
        else await page.keyboard.insertText(text);
        await page.keyboard.press('Tab');
      } else await page.fill(selector, text);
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
    waitFor: (selector, options) => perform('waitFor', selector, options),
    async runSteps({ runUrl, frames, steps }) {
      const trace = [];
      if (steps.some(s => !['click', 'fill', 'waitFor'].includes(s.do))) throw new Error('Unsupported web step');
      const origin = new URL(runUrl).origin;
      const current = await page.url();
      if (current === 'about:blank' || current === 'chrome://new-tab-page/') await page.goto(runUrl);
      for (const item of steps) {
        const { do: action, selector, ...options } = item;
        const index = trace.length;
        try {
          const result = await perform(action, selector, { ...options, frames, origin }, item.value);
          trace.push({ index, do: action, ...(action === 'waitFor' ? result : { dispatched: true }) });
        } catch (error) {
          return { ok: false, failedAt: index, trace, error: error.message };
        }
      }
      return { ok: true, trace };
    }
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
