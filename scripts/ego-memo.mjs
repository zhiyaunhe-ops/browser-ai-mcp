// Per-round operation guidance and bounded, settled runtime observations.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const file of ['../src/memo.js', '../src/program-contract.js']) delete require.cache[require.resolve(file)];
const memo = require('../src/memo.js');
const { assertCall } = require('../src/program-contract.js');
export const VERSION = memo.VERSION;
export const MEMO = memo.MEMO;
export const MEMO_SHORT = memo.MEMO_SHORT;
const registry = globalThis[Symbol.for('browser-ai.memo.bindings')] ||= { pages: new WeakMap(), tasks: new WeakMap() };
const ORIGINAL = Symbol.for('browser-ai.memo.original');
const CAP = 128;
let latest;

function collector() {
  return { sequence: 0, events: [], droppedEvents: 0, counts: {},
    stats: { coords: 0, autoLabel: 0, semantic: 0, evaluated: 0, installed: 0, catalog: null } };
}
function wrap(target, key, invoke) {
  if (typeof target?.[key] !== 'function') return;
  const original = target[key][ORIGINAL] || target[key];
  const wrapped = function (...args) { return invoke.call(this, original, args); };
  wrapped[ORIGINAL] = original;
  // The CDP guard locks the SDK prototype. Attach telemetry on the page instance.
  if (key === 'cdp') Object.defineProperty(target, key, { value: wrapped, configurable: true, writable: true });
  else target[key] = wrapped;
}
async function measured(c, label, method, stage, invoke) {
  const sequence = ++c.sequence, start = Date.now();
  const count = c.counts[stage] ||= { attempted: 0, succeeded: 0, failed: 0 };
  count.attempted++;
  // Reserve by invocation order so a slow early call does not disappear at the cap.
  const event = sequence <= CAP ? { sequence, method, stage, pageLabel: label } : null;
  if (event) c.events.push(event); else c.droppedEvents++;
  try {
    const result = await invoke(); count.succeeded++;
    if (event) {
      event.outcome = 'succeeded';
      for (const key of ['complete', 'truncated', 'reason', 'ok']) {
        const value = result?.[key];
        if (typeof value === 'boolean' || key === 'reason' && typeof value === 'string') event[key] = typeof value === 'string' ? value.slice(0, 240) : value;
      }
    }
    return result;
  } catch (error) {
    count.failed++;
    if (event) { event.outcome = 'failed'; event.errorCode = String(error?.code || error?.name || 'ERROR').slice(0, 100); }
    throw error;
  } finally { if (event) event.durationMs = Date.now() - start; }
}
const shotUrl = new URL('./ego-background-shot.mjs', import.meta.url);
shotUrl.search = new URL(import.meta.url).search;
async function screenshot(page, options) {
  const { backgroundShot } = await import(shotUrl.href);
  return backgroundShot(registry.pages.get(page).c.task, page, options);
}

function instrument(page, c, label, selected = true) {
  if (!page) return page;
  registry.pages.set(page, { c, label: label || page.label || 'unknown' });
  const binding = () => registry.pages.get(page);
  const track = (used = true) => {
    const { c, label } = binding();
    const read = page.events?.[ORIGINAL] || page.events;
    if (used) c.touched.add(label);
    if (c.network) c.network.track(page, label, () => read.call(page));
  };
  if (c.network) {
    if (selected) track(false);
    wrap(page, 'events', async function (original, args) {
      track();
      const events = await original.apply(this, args);
      try { binding().c.network.accept(binding().label, events); }
      catch { /* Preserve the caller's raw event drain. */ }
      return events;
    });
  }
  const stages = { snapshot: 'semantic', screenshot: 'visual', evaluate: 'evaluation',
    click: 'action', dblclick: 'action', hover: 'action', dragAndDrop: 'action', fill: 'action',
    selectOption: 'action', focus: 'action', press: 'action', setInputFiles: 'action', goto: 'action', reload: 'action' };
  for (const key of ['url', 'title', 'cdp', 'fetch', 'waitForSelector', 'waitForLoadState']) {
    if (key === 'cdp') {
      wrap(page, key, async function (original, args) {
        track();
        if (args[0] === 'Page.captureScreenshot' && binding().c.task) {
          const { withPageSession } = await import(shotUrl.href);
          return withPageSession(binding().c.task, page, send => send(args[0], args[1] ?? {}));
        }
        return original.apply(this, args);
      });
    } else if (c.network) wrap(page, key, function (original, args) { track(); return original.apply(this, args); });
  }
  for (const [key, stage] of Object.entries(stages)) wrap(page, key, async function (original, args) {
    const { c, label } = binding();
    track();
    if (c.memo === false) {
      if (key === 'screenshot' && c.task) return screenshot(page, args[0]);
      return original.apply(this, args);
    }
    c.lastPage = page;
    return measured(c, label, `page.${key}`, stage, async () => {
      assertCall(`page.${key}`, args);
      if (key === 'screenshot' && c.task) return screenshot(page, args[0]);
      if (key === 'evaluate') c.stats.evaluated++;
      if (key === 'click') {
        c.stats.semantic++;
        args[1] = { ...(args[1] || {}), label: args[1]?.label || `click ${String(args[0]).slice(0, 80)}` };
      }
      return original.apply(this, args);
    });
  });
  for (const key of ['click', 'move', 'wheel', 'down', 'up']) wrap(page.mouse, key, async function (original, args) {
    const { c, label } = binding();
    track();
    if (c.memo === false) return original.apply(this, args);
    c.lastPage = page;
    return measured(c, label, `page.mouse.${key}`, 'action', async () => {
      assertCall(`page.mouse.${key}`, args);
      if (key === 'click' && Number.isFinite(args[0]) && Number.isFinite(args[1])) {
        c.stats.coords++;
        if (!args[2]?.label) {
          c.stats.autoLabel++;
          args[2] = { ...(args[2] || {}), label: `coordinate click at ${args[0]},${args[1]} -> ${await describeAt(page, args[0], args[1])}` };
        }
      }
      return original.apply(this, args);
    });
  });
  for (const key of ['press', 'type', 'down', 'up', 'insertText']) {
    if (c.network) wrap(page.keyboard, key, function (original, args) { track(); return original.apply(this, args); });
  }
  return page;
}
// Ego assigns monotonically increasing p-labels. Tab-strip order can change.
function managedTabs(tabs) {
  return tabs.filter(t => t.openedBy === 'agent' && /^p\d+$/.test(t.label))
    .sort((a,b) => Number(a.label.slice(1)) - Number(b.label.slice(1)));
}

async function idlePage(page) {
  return page.evaluate(() => {
    function clean(doc) {
      if (!doc || doc.readyState !== 'complete' ||
          doc.querySelector('[contenteditable]:not([contenteditable="false"]),[aria-busy="true"],dialog[open]')) return false;
      return [...doc.querySelectorAll('input,textarea,option,iframe')].every(el => {
        if (el.tagName === 'IFRAME') return clean(el.contentDocument);
        if (el.tagName === 'OPTION') return el.selected === el.defaultSelected ||
          (!el.parentElement.multiple && el.index === 0 && !el.parentElement.querySelector('[selected]'));
        if (['checkbox','radio'].includes(el.type)) return el.checked === el.defaultChecked;
        return el.value === el.defaultValue;
      });
    }
    return clean(document);
  });
}

// Finishing a whole space cannot skip a single edited or user-owned tab.
export async function canReleaseSpace(task) {
  try {
    const tabs = await task.tabs();
    const managed = managedTabs(tabs);
    if (managed.length !== tabs.length) return false;
    for (const tab of managed) if (!await idlePage(task.page(tab.label))) return false;
    return true;
  } catch {
    return false;
  }
}

async function oldestIdle(task, tabs, c, keep) {
  if (!c.canRotate || !await c.canRotate()) return;
  for (const tab of managedTabs(tabs)) {
    if (tab.label === keep) continue;
    const page = task.page(tab.label);
    try {
      if (await idlePage(page) && (!c.network || await c.network.canRetire(tab.label))) return page;
    } catch { /* Navigating or inaccessible pages are not eviction candidates. */ }
  }
}

async function retire(page, c) {
  if (!await c.canRotate()) return false;
  await page.close();
  c.network?.retire(page.label);
  c.rotated.push(page.label);
  return true;
}

export async function pageUsage(task, allowance, settle = false) {
  const c = registry.tasks.get(task);
  let tabs = await task.tabs();
  // A site popup does not go through task.newPage(). Trim only a successful
  // round, retaining the newest page and leaving protected tabs untouched.
  if (settle && c?.canRotate && allowance > 0) {
    while (tabs.filter(t => t.openedBy !== 'unknown').length > allowance) {
      const newest = managedTabs(tabs).at(-1);
      const old = await oldestIdle(task, tabs, c, newest?.label);
      if (!old || !await retire(old, c)) break;
      tabs = await task.tabs();
      if (tabs.some(t => t.label === old.label)) break;
    }
  }
  const agentPages = tabs.filter(tab => tab.openedBy !== 'unknown').length;
  const usage = { agentPages, userPages: tabs.length - agentPages, allowance, overLimit: agentPages > allowance };
  if (c?.rotated.length) {
    usage.closed = c.rotated;
    const next = managedTabs(tabs).at(-1);
    if (next) usage.defaultPage = next.label;
  }
  if (settle && c?.resources && !usage.overLimit && !usage.closed) {
    const resources = new URL('./ego-resources.mjs', import.meta.url);
    resources.search = new URL(import.meta.url).search;
    try {
      const { managePages } = await import(resources.href);
      usage.pages = await managePages(task, tabs, c, idlePage);
    } catch {
      usage.resourcesUnavailable = true;
    }
  }
  return usage;
}

function instrumentTask(task, c) {
  if (!task) return;
  registry.tasks.set(task, c);
  wrap(task, 'page', function (original, args) { return instrument(original.apply(this, args), registry.tasks.get(task), args[0]); });
  for (const key of ['newPage', 'adopt']) wrap(task, key, async function (original, args) {
    const c = registry.tasks.get(task);
    const creating = key === 'newPage' && c.pageAllowance != null;
    const limit = () => Object.assign(new Error('No safely recyclable page. Reuse an existing tab; protect edits and unresolved actions.'), { code: 'EGO_PAGE_LIMIT' });
    let release;
    if (creating) {
      const prior = c.opening;
      c.opening = new Promise(resolve => { release = resolve; });
      if (prior) await prior;
    }
    try {
      let old;
      if (creating) {
        const tabs = await task.tabs();
        if (tabs.filter(t => t.openedBy !== 'unknown').length >= c.pageAllowance) {
          old = c.pageAllowance > 0 && await oldestIdle(task, tabs, c);
          if (!old) throw limit();
        }
      }
      const page = instrument(await original.apply(this, args), c);
      if (old) await retire(old, c);
      c.lastPage = page;
      return page;
    } finally {
      release?.();
    }
  });
  wrap(task, 'pages', async function (original, args) {
    return (await original.apply(this, args)).map(page => instrument(page, registry.tasks.get(task), undefined, false));
  });
}
async function describeAt(page, x, y) {
  try { return await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py);
    if (!el) return 'nothing';
    const own = n => (n.innerText || n.getAttribute('aria-label') || n.getAttribute('title') || '').trim();
    return `${el.tagName.toLowerCase()}:${(own(el) || own(el.parentElement || el)).slice(0, 40).replace(/\s+/g, ' ')}`;
  }, [x, y]); } catch { return 'unknown'; }
}
export async function install(page, opts = {}) {
  if (!page) return { skipped: 'no page' };
  const c = collector(); latest = c;
  c.task = opts.task;
  c.network = opts.network;
  c.selected = opts.pageLabel;
  c.touched = new Set();
  c.resources = opts.resources;
  c.memo = opts.memo;
  c.pageAllowance = opts.pageAllowance;
  c.canRotate = opts.canRotate;
  c.rotated = [];
  instrumentTask(opts.task, c); instrument(page, c, opts.pageLabel);
  if (c.memo === false) return { installed: false };
  page.__egoMemoInstalled = `${VERSION}:${new URL(import.meta.url).search}`;
  c.stats.installed++;
  page.ys = {
    fieldid: key => `button[fieldid$="|${String(key).replace(/^\||\|$/g, '')}"]`,
    visible: (target, selector) => {
      const p = typeof target === 'string' ? page : target;
      return p.evaluate(sel => {
        const el = document.querySelector(sel); if (!el) return false;
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      }, typeof target === 'string' ? target : selector);
    },
    count: () => ({ ...c.stats }),
  };
  for (const [file, stat] of [['ys-locate.mjs', 'locate'], ['ys-page.mjs', 'page'], ['ys-transfer.mjs', 'transfer']]) {
    try {
      const url = new URL(`./${file}`, import.meta.url); url.search = new URL(import.meta.url).search;
      const mod = await import(url.href); mod.attach(page); c.stats[stat] = mod.VERSION;
    } catch (error) { c.stats[`${stat}Error`] = error.message; }
  }
  for (const key of ['context', 'inspect', 'find', 'entries', 'list', 'collect', 'scan', 'readValue', 'waitIdle', 'waitFor', 'click', 'openSplitMenu', 'transferState', 'transferRight']) {
    wrap(page.ys, key, function (original, args) {
      const stage = key === 'click' || key === 'openSplitMenu' || key === 'transferRight' ? 'action' : 'adapter';
      return measured(c, opts.pageLabel || page.label || 'unknown', `ys.${key}`, stage, () => original.apply(this, args));
    });
  }
  globalThis.ys = page.ys;
  if (opts.catalog !== false) {
    try {
      const fs = await import('node:fs');
      const file = join(homedir(), '.browser-ai', 'yonyou-catalog-global.json');
      if (fs.existsSync(file)) c.stats.catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* Optional catalog. */ }
  }
  return { installed: true, version: VERSION, memoChars: MEMO.length, catalog: !!c.stats.catalog };
}
export function banner() { return MEMO; }
export function report(page) {
  const s = (page ? registry.pages.get(page)?.c : latest)?.stats || {};
  return `[ego memo] coords=${s.coords || 0} auto-labeled=${s.autoLabel || 0} semantic=${s.semantic || 0} evaluate=${s.evaluated || 0} catalog=${s.catalog ? 'loaded' : 'none'}`;
}
export function observationTrace(page) {
  const c = page ? registry.pages.get(page)?.c : latest;
  if (!c) return null;
  return { version: 1, events: c.events.map(event => ({ ...event, ...(!event.outcome ? { outcome: 'pending' } : {}) })),
    droppedEvents: c.droppedEvents, counts: structuredClone(c.counts) };
}
export async function readMemoContext(page, mode) {
  const target = registry.pages.get(page)?.c.lastPage || page;
  const pageLabel = registry.pages.get(target)?.label || target.label;
  if (mode === 'url') return { pageLabel, url: await target.url() };
  const moduleUrl = new URL('./ys-page.mjs', import.meta.url);
  moduleUrl.search = new URL(import.meta.url).search;
  const { context } = await import(moduleUrl.href);
  // This read supplies reminders, separate from the caller's observation trace.
  const evaluate = (target.evaluate[ORIGINAL] || target.evaluate).bind(target);
  const state = await context({ evaluate }, { parts: ['status'] });
  if (state.url) return { pageLabel, url: state.url, dialogTitle: state.modal?.title || null };
}
export function prelude(moduleUrl = import.meta.url) {
  return [`const __egoMemo = await import(${JSON.stringify(moduleUrl)});`, 'await __egoMemo.install(page);',
    'console.log(__egoMemo.banner());'].join('\n');
}
