/**
 * yonbip-ego-kit.mjs — Shared YonBIP / WUI / MDF primitives for Ego Lite (`ego-browser nodejs`).
 *
 * Usage inside any Ego Lite `.mjs` script:
 *   import {
 *     ensureSpace, suppressBeforeUnload, getDialogState, handleDialog, clearDialogs,
 *     safeGoto, safeReload, safeClose, grantSitePermissions,
 *     installNetHook, markNet, readNet, waitForCondition, waitIdle,
 *     clickVisible, openService, openExpenseMenuAndNew, setHeaderField, pickRefer,
 *     fillGridCell, saveAndReadback, reopenDraft, inspectFormCompact,
 *     inspectPageCompact, runSteps, checkSession
 *   } from "file:///D:/Yoncode/tools/yonbip-ego-kit.mjs";
 *
 * Design rules:
 * - Uses ONLY documented Ego Lite Page/TaskSpace APIs (no Playwright `locator()` / `getByRole()`).
 * - Replaces fixed `waitForTimeout` with bounded condition polling (`waitForCondition`).
 * - Returns compact JSON state + traceIds so multi-step flows run in 1 batched script instead of
 *   1-click-per-script loops and screenshot polling.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const _suppressedNewDocPages = new WeakSet();

const BEFOREUNLOAD_SUPPRESS_SCRIPT = `(() => {
  const suppressWin = (win) => {
    try {
      if (!win || win.__egoKitBeforeUnloadSuppressed) return;
      const proto = win.EventTarget && win.EventTarget.prototype;
      if (proto && !proto.__egoKitAddEventWrapped) {
        const origAdd = proto.addEventListener;
        proto.addEventListener = function (type, listener, options) {
          if (String(type).toLowerCase() === "beforeunload") return;
          return origAdd.call(this, type, listener, options);
        };
        proto.__egoKitAddEventWrapped = true;
      }
      try { win.onbeforeunload = null; } catch {}
      try {
        Object.defineProperty(win, "onbeforeunload", {
          configurable: true,
          get() { return null; },
          set() {},
        });
      } catch {}
      win.__egoKitBeforeUnloadSuppressed = true;
    } catch {}
  };
  suppressWin(window);
  try {
    for (let i = 0; i < window.frames.length; i += 1) {
      suppressWin(window.frames[i]);
    }
  } catch {}
})();`;

function toRegexSpec(v) {
  if (v instanceof RegExp) return { source: v.source, flags: v.flags };
  if (typeof v === "string") return { source: v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags: "i" };
  return null;
}

/**
 * Return the currently open native JavaScript dialog state from `page.info()`, or `null`.
 */
export async function getDialogState(page) {
  try {
    const info = await page.info();
    return info?.dialog || null;
  } catch {
    return null;
  }
}

/**
 * Handle one or more currently open native JavaScript dialogs (`beforeunload`, `alert`, `confirm`, `prompt`).
 * Returns `{ handled, dialogs }` without throwing if no dialog is present.
 */
export async function handleDialog(page, {
  action = "accept",
  promptText,
  maxDialogs = 5,
  acceptTypes = null,
  dismissTypes = null,
} = {}) {
  const dialogs = [];
  for (let i = 0; i < maxDialogs; i += 1) {
    const dialog = await getDialogState(page);
    if (!dialog) break;

    const dtype = String(dialog.type || "").toLowerCase();
    let shouldAccept = action !== "dismiss";
    if (Array.isArray(dismissTypes) && dismissTypes.map((t) => String(t).toLowerCase()).includes(dtype)) {
      shouldAccept = false;
    } else if (Array.isArray(acceptTypes) && acceptTypes.map((t) => String(t).toLowerCase()).includes(dtype)) {
      shouldAccept = true;
    }

    let ok = false;
    let method = shouldAccept ? "acceptDialog" : "dismissDialog";
    try {
      ok = shouldAccept
        ? await page.acceptDialog(promptText !== undefined ? String(promptText) : undefined)
        : await page.dismissDialog();
    } catch {
      ok = false;
    }

    if (!ok) {
      method = "cdp:Page.handleJavaScriptDialog";
      try {
        const params = shouldAccept
          ? (promptText !== undefined ? { accept: true, promptText: String(promptText) } : { accept: true })
          : { accept: false };
        await page.cdp("Page.handleJavaScriptDialog", params);
        ok = true;
      } catch {
        ok = false;
      }
    }

    dialogs.push({
      type: dialog.type || "unknown",
      message: dialog.message || "",
      action: shouldAccept ? "accept" : "dismiss",
      method,
      ok,
    });
    if (!ok) break;
    await sleep(120);
  }
  return { handled: dialogs.length, dialogs };
}

/**
 * Convenience wrapper that accepts any currently open native JS dialog(s).
 */
export async function clearDialogs(page, options = {}) {
  return handleDialog(page, { action: "accept", ...options });
}

/**
 * Prevent `beforeunload` ("Leave site? Changes you made may not be saved.") dialogs
 * on both the current document (plus accessible same-origin iframes) and all future
 * documents/iframes loaded in this Page via `Page.addScriptToEvaluateOnNewDocument`.
 */
export async function suppressBeforeUnload(page, { installOnNewDocument = true } = {}) {
  let newDocIdentifier = null;
  if (installOnNewDocument && !_suppressedNewDocPages.has(page)) {
    try {
      const res = await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
        source: BEFOREUNLOAD_SUPPRESS_SCRIPT,
      });
      newDocIdentifier = res?.identifier ?? true;
      _suppressedNewDocPages.add(page);
    } catch {
      // Ignore if target does not accept CDP at this instant.
    }
  }

  let currentCleared = false;
  const openDialog = await getDialogState(page);
  if (!openDialog) {
    try {
      await page.evaluate(BEFOREUNLOAD_SUPPRESS_SCRIPT);
      currentCleared = true;
    } catch {
      currentCleared = false;
    }
  }

  return { ok: !!(newDocIdentifier || currentCleared || _suppressedNewDocPages.has(page)), currentCleared, newDocIdentifier };
}

async function runWithDialogAutoAccept(page, fn, { acceptDialog = true, pollMs = 200 } = {}) {
  if (!acceptDialog) {
    const value = await fn();
    return { value, dialogsHandled: [] };
  }

  let done = false;
  const dialogsHandled = [];
  const watcher = (async () => {
    while (!done) {
      await sleep(pollMs);
      if (done) break;
      const res = await handleDialog(page, { action: "accept", maxDialogs: 3 }).catch(() => ({ handled: 0, dialogs: [] }));
      if (res.handled > 0) dialogsHandled.push(...res.dialogs);
    }
  })();

  try {
    const value = await fn();
    return { value, dialogsHandled };
  } finally {
    done = true;
    await watcher.catch(() => {});
  }
}

/**
 * Navigate safely without hanging on `beforeunload` or stale native JS dialogs.
 */
export async function safeGoto(page, url, {
  waitUntil = "domcontentloaded",
  timeout = 25000,
  acceptDialog = true,
  suppress = true,
  referer,
} = {}) {
  const dialogsHandled = [];
  if (acceptDialog) {
    const pre = await clearDialogs(page);
    dialogsHandled.push(...pre.dialogs);
  }
  if (suppress) {
    await suppressBeforeUnload(page);
  }
  const opts = { waitUntil, timeout };
  if (referer !== undefined) opts.referer = referer;
  const { dialogsHandled: mid } = await runWithDialogAutoAccept(
    page,
    () => page.goto(url, opts),
    { acceptDialog }
  );
  dialogsHandled.push(...mid);
  return {
    ok: true,
    url: await page.url().catch(() => url),
    dialogsHandled,
  };
}

/**
 * Reload safely without hanging on `beforeunload` or stale native JS dialogs.
 */
export async function safeReload(page, {
  waitUntil = "domcontentloaded",
  timeout = 25000,
  acceptDialog = true,
  suppress = true,
} = {}) {
  const dialogsHandled = [];
  if (acceptDialog) {
    const pre = await clearDialogs(page);
    dialogsHandled.push(...pre.dialogs);
  }
  if (suppress) {
    await suppressBeforeUnload(page);
  }
  const { dialogsHandled: mid } = await runWithDialogAutoAccept(
    page,
    () => page.reload({ waitUntil, timeout }),
    { acceptDialog }
  );
  dialogsHandled.push(...mid);
  return {
    ok: true,
    url: await page.url().catch(() => ""),
    dialogsHandled,
  };
}

/**
 * Close a Page safely without hanging on `beforeunload` or open native JS dialogs.
 */
export async function safeClose(page, { acceptDialog = true, suppress = true } = {}) {
  const dialogsHandled = [];
  if (acceptDialog) {
    const pre = await clearDialogs(page);
    dialogsHandled.push(...pre.dialogs);
  }
  if (suppress) {
    await suppressBeforeUnload(page, { installOnNewDocument: false });
  }
  const { dialogsHandled: mid } = await runWithDialogAutoAccept(
    page,
    () => page.close(),
    { acceptDialog }
  );
  dialogsHandled.push(...mid);
  return { ok: true, dialogsHandled };
}

export const DEFAULT_SITE_ALLOW_CATEGORIES = [
  "multiple-automatic-downloads",
  "popups",
  "clipboard",
  "local-network",
  "loopback-network",
  "location",
  "notifications",
  "window-management",
  "local-fonts",
  "idle-detection",
  "auto-picture-in-picture",
  "captured-surface-control",
  "web-app-installation",
];

/**
 * Persistently grant Chrome site permissions for one or more origins in the current Profile
 * via `chrome://settings/content/siteDetails` (works even while Ego Lite is running).
 */
export async function grantSitePermissions(page, {
  origins = [
    "https://global.yonyoucloud.com",
    "https://c1.yonyoucloud.com",
    "https://c2.yonyoucloud.com",
    "https://c4.yonyoucloud.com",
    "https://design.yonyoucloud.com",
    "https://euc.yonyoucloud.com",
  ],
  categories = DEFAULT_SITE_ALLOW_CATEGORIES,
} = {}) {
  const results = {};
  for (const origin of origins) {
    const url = `chrome://settings/content/siteDetails?site=${encodeURIComponent(origin)}`;
    await safeGoto(page, url, { waitUntil: "domcontentloaded", timeout: 15000, suppress: false });
    await page.waitForFunction(
      () => {
        let found = 0;
        const walk = (root) => {
          if (!root || !root.querySelectorAll) return;
          for (const el of root.querySelectorAll("*")) {
            if (el.tagName && el.tagName.toLowerCase() === "site-details-permission") found += 1;
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        walk(document);
        return found >= 10;
      },
      undefined,
      { timeout: 10000, polling: 150 }
    );
    await sleep(250);
    results[origin] = await page.evaluate((cats) => {
      const wanted = new Set(cats);
      const changed = {};
      const walk = (root) => {
        if (!root || !root.querySelectorAll) return;
        for (const el of root.querySelectorAll("*")) {
          if (el.tagName && el.tagName.toLowerCase() === "site-details-permission") {
            const cat = el.category || el.getAttribute("category") || "";
            if (wanted.has(cat)) {
              const sel = el.shadowRoot?.querySelector("select");
              if (sel && [...sel.options].some((o) => o.value === "allow" && !o.disabled)) {
                const prev = sel.value;
                if (prev !== "allow") {
                  sel.value = "allow";
                  sel.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
                }
                changed[cat] = { prev, now: sel.value };
              }
            }
          }
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(document);
      return changed;
    }, categories);
    await sleep(250);
  }
  return { ok: true, results };
}

/**
 * Reuse or create a TaskSpace by numeric ID or exact name, and return its active managed Page.
 * By default, clears any stale native JS dialogs and suppresses future `beforeunload` prompts.
 */
export async function ensureSpace(nameOrId, {
  profileId,
  autoSuppressBeforeUnload = true,
  autoClearDialogs = true,
} = {}) {
  const spaces = await globalThis.listTaskSpaces();
  const entry =
    typeof nameOrId === "number"
      ? spaces.find((s) => s.id === nameOrId)
      : spaces.find((s) => s.name === nameOrId);

  if (entry && profileId && entry.profileId !== profileId) {
    throw new Error(`TaskSpace #${entry.id} has profileId ${entry.profileId}, not requested ${profileId}`);
  }

  let task;
  if (!entry) {
    if (typeof nameOrId === "number") {
      throw new Error(`TaskSpace #${nameOrId} not found`);
    }
    task = profileId
      ? await globalThis.taskSpace(nameOrId, { profileId })
      : await globalThis.taskSpace(nameOrId);
  } else if (entry.ownership === "user") {
    task = await globalThis.claimTaskSpace(entry.id);
  } else if (entry.ownership === "agentDelegatedToUser") {
    task = await globalThis.takeOverTaskSpace(entry.id);
  } else {
    task = await globalThis.taskSpace(entry.id);
  }

  const pages = await task.pages();
  let page = pages[0];
  if (!page) {
    const tabs = await task.tabs();
    if (!tabs.length) {
      page = await task.newPage();
    } else {
      const target = tabs.find((t) => t.active) || tabs[0];
      page = await task.adopt(target.page);
    }
  }

  const dialogsCleared = autoClearDialogs ? await clearDialogs(page) : { handled: 0, dialogs: [] };
  const beforeUnloadSuppressed = autoSuppressBeforeUnload
    ? await suppressBeforeUnload(page)
    : { ok: false, currentCleared: false, newDocIdentifier: null };

  return {
    task,
    page,
    spaceId: task.spaceId,
    label: page.label,
    url: await page.url(),
    title: await page.title().catch(() => ""),
    dialogsCleared,
    beforeUnloadSuppressed,
    tabs: (await task.tabs()).map((t) => ({
      label: t.label,
      title: t.title,
      url: t.url,
      active: t.active,
      openedBy: t.openedBy,
    })),
  };
}

/**
 * Poll `page.evaluate(fn, arg)` until it returns a truthy value; returns that value or `null` on timeout.
 */
export async function waitForCondition(page, fn, arg, { timeout = 15000, interval = 250 } = {}) {
  return poll(() => arg === undefined ? page.evaluate(fn) : page.evaluate(fn, arg), { timeout, interval });
}

async function poll(read, { timeout, interval }) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const res = await read();
      if (res) return res;
    } catch {
      // Transient navigation/frame reload — keep polling until deadline.
    }
    await sleep(interval);
  }
  return null;
}

/**
 * Wait until WUI/MDF loading masks disappear.
 */
export async function waitIdle(page, { timeout = 15000, quietMs = 300 } = {}) {
  const res = await waitForCondition(
    page,
    () => {
      const busy = [...document.querySelectorAll(
        ".wui-spin-spinning, .u-loading-backdrop, .loading-mask, .mdf-loading, [class*='spin-spinning']"
      )].some((el) => {
        const r = el.getBoundingClientRect();
        return el.offsetParent !== null && r.width > 10 && r.height > 10;
      });
      return !busy;
    },
    undefined,
    { timeout, interval: 250 }
  );
  if (quietMs > 0) await sleep(quietMs);
  return !!res;
}

/**
 * Idempotently hook window.fetch + XMLHttpRequest inside the page to capture API responses & traceIds.
 */
export async function installNetHook(page) {
  return page.evaluate(() => {
    if (window.__egoKitNetHooked) return { hooked: true, count: (window.__egoKitNet || []).length };
    window.__egoKitNet = [];
    const push = (entry) => {
      // A short V8 substring can pin the entire response. Copy only the
      // compact record across the structured-clone boundary before retaining it.
      const history = window.__egoKitNet;
      history.push(structuredClone(entry));
      if (history.length > 250) {
        history.shift();
        if (window.__egoKitNetMark > 0) window.__egoKitNetMark--;
      }
    };
    const parseMeta = (txt) => {
      if (!txt || typeof txt !== "string") return {};
      try {
        const j = JSON.parse(txt);
        return {
          traceId: j.traceId || j.traceid || j.data?.traceId || null,
          code: j.code ?? null,
          message: typeof j.message === "string" ? j.message.slice(0, 180) : null,
          billId: j.data?.id || j.data?.billid || j.data?.pk_bill || null,
          billCode: j.data?.code || j.data?.vbillcode || null,
        };
      } catch {
        const m = /"traceId"\s*:\s*"([^"]+)"/.exec(txt);
        return { traceId: m ? m[1] : null };
      }
    };

    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      const req = args[0];
      const url = typeof req === "string" ? req : req?.url || "";
      const method = (args[1]?.method || (typeof req === "object" && req?.method) || "GET").toUpperCase();
      const resp = await origFetch.apply(this, args);
      try {
        // Reading an event stream to EOF would keep a second, growing copy
        // alive for the lifetime of the stream. Binary downloads aren't JSON.
        const type = resp.headers.get("content-type") || "";
        if (/^(?:text\/event-stream\b|(?:audio|video|image|font)\/|application\/(?:octet-stream|pdf|zip)\b)/i.test(type)) {
          push({ ts: Date.now(), method, url: url.slice(0, 220), status: resp.status, snippet: "", bodySkipped: true });
          return resp;
        }
        resp.clone().text().then((txt) => {
          const meta = parseMeta(txt);
          push({ ts: Date.now(), method, url: url.slice(0, 220), status: resp.status, ...meta, snippet: (txt || "").slice(0, 240) });
        }).catch(() => {});
      } catch {}
      return resp;
    };

    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__ekMethod = String(method || "GET").toUpperCase();
      this.__ekUrl = String(url || "");
      // Install before callers set onload and reuse the XHR there. A stable
      // callback is deduplicated by EventTarget across open/abort cycles.
      this.addEventListener("load", onLoad);
      return origOpen.apply(this, [method, url, ...rest]);
    };
    function onLoad() {
      try {
        const txt = typeof this.responseText === "string" ? this.responseText : "";
        const meta = parseMeta(txt);
        push({ ts: Date.now(), method: this.__ekMethod || "GET", url: (this.__ekUrl || "").slice(0, 220), status: this.status, ...meta, snippet: txt.slice(0, 240) });
      } catch {}
    }
    window.__egoKitNetHooked = true;
    return { hooked: true, count: 0 };
  });
}

export async function markNet(page) {
  await installNetHook(page);
  return page.evaluate(() => {
    window.__egoKitNetMark = (window.__egoKitNet || []).length;
    return window.__egoKitNetMark;
  });
}

export async function readNet(page, { urlPattern, sinceMark = true, limit = 25 } = {}) {
  const rx = toRegexSpec(urlPattern);
  return page.evaluate(
    ({ rx, sinceMark, limit }) => {
      const all = window.__egoKitNet || [];
      const start = sinceMark && typeof window.__egoKitNetMark === "number" ? window.__egoKitNetMark : 0;
      let list = all.slice(start);
      if (rx) {
        const re = new RegExp(rx.source, rx.flags);
        list = list.filter((e) => re.test(e.url || ""));
      }
      return list.slice(-limit);
    },
    { rx, sinceMark, limit }
  );
}

// Keep the decision in the live form, across browser_run calls, never in a global task cache.
async function reserveWrite(page, action) {
  return page.evaluate((action) => {
    const visible = (el) => el.offsetParent !== null;
    const fields = [...document.querySelectorAll("input[fieldid]:not([type=password]), textarea[fieldid], select[fieldid]")].filter(visible);
    const anchor = fields.find(el => el.getAttribute("fieldid").endsWith("|code")) || fields[0];
    if (!anchor) return null;
    const guards = window.__egoKitWrites ??= new WeakMap();
    const values = JSON.stringify([
      fields.map(el => [el.getAttribute("fieldid"), el.value, el.checked]),
      [...document.querySelectorAll(".wui-table-row, [role=row]")].filter(visible).map(el => el.innerText),
    ]);
    const previous = guards.get(anchor);
    if (previous && (previous.uncertain || previous.values === values)) {
      return { ok: false, error: "repeat_write_blocked", previousAction: previous.action,
        nextAction: previous.uncertain ? "verify_original_read_only" : "correct_input_or_prerequisite" };
    }
    guards.set(anchor, { action, values, uncertain: true });
    return null;
  }, action);
}

async function settleWrite(page, action, state) {
  await page.evaluate(({ action, state }) => {
    const guards = window.__egoKitWrites;
    if (!guards) return;
    for (const field of document.querySelectorAll("input[fieldid], textarea[fieldid], select[fieldid]")) {
      const prior = guards.get(field);
      if (prior?.action !== action || field.offsetParent === null) continue;
      if (state === "rejected") prior.uncertain = false;
      if (state === "acknowledged" || state === "not_clicked") guards.delete(field);
    }
  }, { action, state });
}

/**
 * Find a visible DOM element matching selector + optional text, scroll into view, and click its center.
 */
export async function clickVisible(page, {
  selector = "*",
  text = null,
  exact = false,
  index = -1,
  withinSelector = null,
  label = null,
  timeout = 8000,
  dblclick = false,
  interval = 250,
} = {}) {
  const rx = text instanceof RegExp ? { source: text.source, flags: text.flags } : null;
  const target = await waitForCondition(
    page,
    ({ selector, textStr, rx, exact, index, withinSelector }) => {
      const root = withinSelector ? document.querySelector(withinSelector) : document;
      if (!root) return null;
      const re = rx ? new RegExp(rx.source, rx.flags) : null;
      const matches = [...root.querySelectorAll(selector)].filter((el) => {
        if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
        if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const t = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
        if (re) return re.test(t);
        if (textStr !== null) return exact ? t === textStr : t.toLowerCase().includes(textStr.toLowerCase());
        return true;
      });
      if (!matches.length) return null;
      const el = index < 0 ? matches[Math.max(0, matches.length + index)] : matches[Math.min(index, matches.length - 1)];
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
        w: Math.round(r.width),
        h: Math.round(r.height),
        tag: el.tagName,
        fieldid: el.getAttribute("fieldid") || null,
        text: (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80),
        matchCount: matches.length,
      };
    },
    { selector, textStr: typeof text === "string" ? text : null, rx, exact, index, withinSelector },
    { timeout, interval }
  );

  if (!target) {
    return { ok: false, error: "not_found", selector, text: String(text ?? "") };
  }

  const submit = /^(submit|save and submit|提交|保存并提交)$/i.test(target.text);
  if (submit) {
    const blocked = await reserveWrite(page, "submit");
    if (blocked) return blocked;
  }
  const opts = label ? { label } : undefined;
  if (dblclick && !submit) {
    await page.mouse.click(target.x, target.y, opts);
    await sleep(80);
    await page.mouse.click(target.x, target.y, opts);
  } else {
    await page.mouse.click(target.x, target.y, opts);
  }
  return { ok: true, ...target, ...(submit ? { nextAction: "verify_workflow_read_only" } : {}) };
}

/**
 * Detect whether the current page has dropped to CAS login or a session-expired mask.
 * Checks native JS dialog state first so an open dialog does not throw `PageDialogOpenedError`.
 */
export async function checkSession(page, { autoAcceptDialog = false } = {}) {
  let nativeDialog = await getDialogState(page);
  if (nativeDialog && autoAcceptDialog) {
    await clearDialogs(page);
    nativeDialog = await getDialogState(page);
  }
  if (nativeDialog) {
    return {
      ok: true,
      blockedByDialog: true,
      nativeDialog,
      casUrl: false,
      expiredText: false,
      loginForm: false,
      url: nativeDialog.url || (await page.url().catch(() => "")),
    };
  }
  return page.evaluate(() => {
    const href = location.href || "";
    const body = (document.body?.innerText || "").slice(0, 1500);
    const casUrl = /cas\/login|idp\.|login\.yonyoucloud/i.test(href);
    const expiredText = /session.*expired|登录.*失效|重新登录|please log in again|登录已过期/i.test(body);
    const frame = document.querySelector('iframe#yonbip_login_id');
    const embeddedLogin = !!frame?.getClientRects().length && new URL(frame.src, href).pathname === '/cas/login';
    const loginForm = embeddedLogin || (!!document.querySelector('input[type="password"]') && /sign in|log in|登录/i.test(body));
    return {
      ok: !(casUrl || expiredText || loginForm),
      casUrl,
      expiredText,
      loginForm,
      url: href,
    };
  });
}

/**
 * Open an Expense Management list (reusing active tab if already there) and optionally open a New form
 * by selecting a transaction type in the wizard modal.
 */
export async function openExpenseMenuAndNew(page, {
  serviceQuery = null,
  menuText = "General Expense Report",
  transType = null,
  baseUrl = "https://global.yonyoucloud.com/",
  timeout = 30000,
} = {}) {
  const t0 = Date.now();
  await installNetHook(page);

  const curUrl = await page.url();
  if (!curUrl || !curUrl.includes("yonyoucloud.com")) {
    await safeGoto(page, baseUrl, { waitUntil: "domcontentloaded", timeout });
    await waitIdle(page, { timeout: 15000 });
  }

  const sess = await checkSession(page);
  if (!sess.ok) {
    return { ok: false, blocker: "session_expired", ...sess, elapsedMs: Date.now() - t0 };
  }

  // 1) Check if target list tab is already open
  const tabRe = menuText instanceof RegExp ? menuText : new RegExp(menuText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const existingTab = await clickVisible(page, {
    selector: ".wui-tabs-tab, [role='tab'], .wui-tabs-nav li",
    text: tabRe,
    label: `switch tab ${String(menuText).slice(0, 20)}`,
    timeout: 1500,
  });

  if (!existingTab.ok) {
    // Try clicking top-level "Expense Management" if menu search is not visible
    const searchSel = 'input[placeholder*="Service"], input[placeholder*="服务"], input[placeholder*="Search"], input[placeholder*="搜索"]';
    let hasSearch = await waitForCondition(page, (s) => !!document.querySelector(s), searchSel, { timeout: 1200 });
    if (!hasSearch) {
      await clickVisible(page, {
        selector: "a, span, div, li, button",
        text: /Expense Management|费用管理|费控/i,
        label: "open Expense Management",
        timeout: 4000,
      });
      await waitIdle(page, { timeout: 10000 });
      hasSearch = await waitForCondition(page, (s) => !!document.querySelector(s), searchSel, { timeout: 4000 });
    }

    // Search in Service Name box if present
    const q = serviceQuery || (typeof menuText === "string" ? menuText : null);
    if (hasSearch && q) {
      const box = await clickVisible(page, { selector: searchSel, label: "focus service search", timeout: 3000 });
      if (box.ok) {
        await page.keyboard.press("Control+a");
        await page.keyboard.press("Backspace");
        await page.keyboard.type(q);
        await sleep(800);
      }
    }

    // Click the matching menu entry / card
    const opened = await clickVisible(page, {
      selector: "a, li, span, div[class*='menu'], div[class*='item'], div[class*='card']",
      text: tabRe,
      label: `open ${String(menuText).slice(0, 22)}`,
      timeout: 8000,
    });
    if (!opened.ok) {
      return { ok: false, step: "open_menu", error: "menu_not_found", menuText: String(menuText), elapsedMs: Date.now() - t0 };
    }
  }

  // Wait for list toolbar ("New" / button.btnAdd)
  const listReady = await waitForCondition(
    page,
    () => {
      const b = document.querySelector("button.btnAdd") ||
        [...document.querySelectorAll("button")].find((x) => x.offsetParent !== null && /^(New|新增)$/i.test((x.innerText || "").trim()));
      return b ? { found: true, text: (b.innerText || "").trim() } : null;
    },
    undefined,
    { timeout: 18000 }
  );

  if (!listReady) {
    const sess2 = await checkSession(page);
    return {
      ok: false,
      step: "wait_list",
      blocker: sess2.ok ? "list_not_ready" : "session_expired",
      url: await page.url(),
      elapsedMs: Date.now() - t0,
    };
  }

  if (!transType) {
    return { ok: true, step: "list_ready", url: await page.url(), elapsedMs: Date.now() - t0 };
  }

  // 2) Click New button
  await markNet(page);
  const newClick = await clickVisible(page, {
    selector: "button.btnAdd, button",
    text: /^(New|新增)$/i,
    label: "click New bill",
    timeout: 6000,
  });
  if (!newClick.ok) {
    return { ok: false, step: "click_new", error: "new_button_not_found", elapsedMs: Date.now() - t0 };
  }

  // Wait for either transaction-type wizard modal OR direct bill form
  // Note: strictly scope radios inside a modal/drawer/panel so list-level "Header / Header + Items" radios are ignored.
  const wizardOrForm = await waitForCondition(
    page,
    () => {
      const modals = [...document.querySelectorAll(".wui-modal-content, .wui-dialog, [class*='modal-content'], [class*='drawer-body']")].filter((m) => {
        const r = m.getBoundingClientRect();
        return m.offsetParent !== null && r.width > 240 && r.height > 150;
      });
      for (const m of modals.reverse()) {
        const radios = [...m.querySelectorAll("label.wui-radio")]
          .filter((e) => e.offsetParent !== null)
          .map((r) => (r.innerText || "").trim().slice(0, 80))
          .filter((t) => t && !/^(Header|Header \+ Items|表头|表头\+表体)$/i.test(t));
        if (radios.length > 0) {
          return { kind: "wizard", radios };
        }
      }
      const codeInput = document.querySelector('input[fieldid*="|code"]');
      if (codeInput && codeInput.offsetParent !== null) {
        return { kind: "form", fieldid: codeInput.getAttribute("fieldid"), code: codeInput.value || "" };
      }
      return null;
    },
    undefined,
    { timeout: 18000 }
  );

  if (!wizardOrForm) {
    return { ok: false, step: "wait_wizard_or_form", url: await page.url(), elapsedMs: Date.now() - t0 };
  }

  if (wizardOrForm.kind === "wizard") {
    const ttRe = transType instanceof RegExp ? transType : new RegExp(String(transType).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const radioPick = await clickVisible(page, {
      selector: ".wui-modal-content label.wui-radio, .wui-dialog label.wui-radio, [class*='modal-content'] label.wui-radio",
      text: ttRe,
      label: `pick transType ${String(transType).slice(0, 20)}`,
      timeout: 6000,
    });
    if (!radioPick.ok) {
      return {
        ok: false,
        step: "select_trans_type",
        transType: String(transType),
        availableRadios: wizardOrForm.radios,
        elapsedMs: Date.now() - t0,
      };
    }
    await sleep(400);
    const genClick = await clickVisible(page, {
      selector: ".wui-modal-content button, button",
      text: /^(Generate Document|生成单据|Confirm|确定|OK)$/i,
      label: "confirm Generate Document",
      timeout: 6000,
    });
    if (!genClick.ok) {
      return { ok: false, step: "confirm_wizard", elapsedMs: Date.now() - t0 };
    }
  }

  // 3) Wait for bill form header to render
  const formReady = await waitForCondition(
    page,
    () => {
      const inputs = [...document.querySelectorAll("input[fieldid]")].filter((i) => i.offsetParent !== null);
      if (inputs.length < 3) return null;
      const codeEl = inputs.find((i) => /\|code$/i.test(i.getAttribute("fieldid") || ""));
      return {
        inputCount: inputs.length,
        billNo: codeEl ? (codeEl.getAttribute("fieldid") || "").split("|")[0] : (inputs[0].getAttribute("fieldid") || "").split("|")[0],
        code: codeEl?.value || "",
      };
    },
    undefined,
    { timeout: 22000 }
  );
  await waitIdle(page, { timeout: 10000 });

  return {
    ok: !!formReady,
    step: formReady ? "form_ready" : "form_timeout",
    ...(formReady || {}),
    net: await readNet(page, { urlPattern: /bill\/add|getTpl|template|transtype/i, limit: 8 }),
    elapsedMs: Date.now() - t0,
  };
}

// Wait for the requested value, not just an elapsed delay. A second
// observation catches editors that revert on blur or replace their input.
async function committedValue(page, read, value, numeric = false) {
  const wanted = String(value ?? "");
  let previous;
  return poll(async () => {
    const actual = await read();
    const same = actual != null && (actual === wanted || (numeric && wanted.trim() !== "" &&
      actual.trim() !== "" && Number(actual.replaceAll(",", "")) === Number(wanted)));
    const stable = same && previous === actual;
    previous = same ? actual : undefined;
    return stable && { actual };
  }, { timeout: 3500, interval: 55 });
}

/** Fill a header text/number input and check its value after commit. */
export async function setHeaderField(page, { billNo, field, fieldid, value, clearFirst = true, pressTab = true } = {}) {
  const fid = fieldid || `${billNo}|${field}`;
  const loc = await waitForCondition(
    page,
    (fid) => {
      const el = document.querySelector(`[fieldid="${fid}"]`);
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const inp = el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? el : el.querySelector("input, textarea");
      if (!inp) return null;
      const r = inp.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return null;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), before: inp.value || "", numeric: inp.type === "number" || inp.getAttribute("role") === "spinbutton" };
    },
    fid,
    { timeout: 8000, interval: 60 }
  );

  if (!loc) return { ok: false, error: "field_not_found", fieldid: fid };

  await page.mouse.click(loc.x, loc.y, { label: `focus ${field || fid}` });
  const focused = await waitForCondition(page, (id) => {
    const el = document.querySelector(`[fieldid="${id}"]`);
    const input = document.activeElement;
    return el?.contains(input) && /^(INPUT|TEXTAREA)$/.test(input.tagName) && !input.readOnly && !input.disabled;
  }, fid, { timeout: 1500, interval: 50 });
  if (!focused) return { ok: false, fieldid: fid, error: "field_not_focused" };
  if (clearFirst) {
    await page.keyboard.press("Control+a");
    if (value == null || String(value) === "") await page.keyboard.press("Backspace");
  }
  if (value !== undefined && value !== null && String(value) !== "") {
    await page.keyboard.insertText(String(value));
  }
  if (pressTab) await page.keyboard.press("Tab");
  const read = () => page.evaluate(({ fid, pressTab }) => {
    const el = document.querySelector(`[fieldid="${fid}"]`);
    const inp = el?.matches("input,textarea") ? el : el?.querySelector("input,textarea");
    if (!inp || (pressTab && inp === document.activeElement)) return null;
    return inp.value;
  }, { fid, pressTab });
  const confirmed = clearFirst ? await committedValue(page, read, value, loc.numeric) : null;
  const after = confirmed?.actual ?? await read();
  const ok = clearFirst ? !!confirmed : after != null;
  return { ok, fieldid: fid, before: loc.before, after, ...(!ok ? { error: "header_value_not_committed" } : {}) };
}

/** Select a row and wait for auto-close or confirmation before reading its value. */
export async function pickRefer(page, {
  billNo,
  field,
  fieldid,
  query = null,
  match = null,
  searchFieldHint = "code",
  clearFirst = false,
  alreadyOpen = false,
  timeout = 15000,
} = {}) {
  const fid = fieldid || (billNo && field ? `${billNo}|${field}` : null);
  const readVal = async () => {
    if (!fid) return null;
    return page.evaluate((fid) => {
      const el = document.querySelector(`[fieldid="${fid}"]`);
      const inp = el && el.tagName === "INPUT" ? el : el?.querySelector("input");
      return inp ? inp.value : (el?.innerText || "").trim() || null;
    }, fid);
  };
  const before = await readVal();

  if (!alreadyOpen) {
    if (clearFirst && fid) {
      await clickVisible(page, { selector: `[fieldid="${fid}_clear"]`, label: `clear ${field || fid}`, timeout: 1200 });
      await sleep(300);
    }
    let opened = { ok: false };
    if (fid) {
      opened = await clickVisible(page, {
        selector: `[fieldid="${fid}_canzhaoSingle"], [fieldid="${fid}"] .wui-input-suffix, [fieldid="${fid}"] .icon-canzhao`,
        label: `open refer ${field || fid}`,
        timeout: 4000,
      });
    }
    if (!opened.ok && fid) {
      // Click input and check if smart-search popover offers "Open Reference Popup Window"
      await clickVisible(page, { selector: `[fieldid="${fid}"]`, label: `focus refer ${field || fid}`, timeout: 3000 });
      await sleep(500);
      await clickVisible(page, {
        selector: ".wui-popover.smart-search-popover a, .wui-popover.smart-search-popover span, .wui-popover.smart-search-popover div",
        text: /Open Reference Popup Window|打开参照|更多/i,
        label: "open reference popup",
        timeout: 2500,
      });
    }
  }

  // Wait for visible modal/dialog with rows or search input
  const modal = await waitForCondition(
    page,
    (hint) => {
      const mods = [...document.querySelectorAll(".wui-modal-content, .wui-dialog")].filter((m) => {
        const r = m.getBoundingClientRect();
        return r.width > 300 && r.height > 200 && getComputedStyle(m).visibility !== "hidden";
      });
      const m = mods[mods.length - 1];
      if (!m) return null;
      const inputs = [...m.querySelectorAll("input")].filter((i) => i.offsetParent !== null && i.type !== "checkbox" && i.type !== "radio").map((i) => {
        const r = i.getBoundingClientRect();
        return { fid: i.getAttribute("fieldid") || "", ph: i.placeholder || "", x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      });
      const rows = [...m.querySelectorAll("[role='row'], tr, .fixedDataTableRowLayout_rowWrapper")].filter((e) => e.offsetParent !== null);
      if (!inputs.length && rows.length < 2) return null;
      const preferred = inputs.find((i) => new RegExp(hint, "i").test(i.fid + " " + i.ph)) || inputs[0] || null;
      return { open: true, inputCount: inputs.length, rowCount: rows.length, searchInput: preferred };
    },
    searchFieldHint,
    { timeout }
  );

  if (!modal) {
    return { ok: false, error: "refer_modal_not_opened", fieldid: fid, before };
  }

  if (query && modal.searchInput) {
    const fid = modal.searchInput.fid;
    let filled = false;
    if (fid) {
      // Scope strictly to `input[fieldid="..."]` because YonBIP grid header cells often share the same fieldid!
      const uniqueInput = await page.evaluate((f) => document.querySelectorAll(`input[fieldid="${f}"]`).length === 1, fid);
      if (uniqueInput) {
        try {
          await page.fill(`input[fieldid="${fid}"]`, String(query));
          await page.keyboard.press("Enter");
          filled = true;
        } catch {}
      }
    }
    if (!filled) {
      await page.mouse.click(modal.searchInput.x, modal.searchInput.y, { label: "focus refer search" });
      await sleep(120);
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(String(query));
      await page.keyboard.press("Enter");
    }
    await waitIdle(page, { timeout: 8000, quietMs: 700 });
  }

  const matchRe = toRegexSpec(match || query || ".");
  const rowTarget = await waitForCondition(
    page,
    (rx) => {
      const mods = [...document.querySelectorAll(".wui-modal-content, .wui-dialog")].filter((m) => m.getBoundingClientRect().width > 300 && getComputedStyle(m).visibility !== "hidden");
      const m = mods[mods.length - 1];
      if (!m) return null;
      const re = new RegExp(rx.source, rx.flags);
      const rows = [...m.querySelectorAll("[role='row'], tbody tr")].filter((e) => {
        const r = e.getBoundingClientRect();
        if (e.offsetParent === null || r.width < 80 || r.height < 18) return false;
        if (e.querySelector("th") || e.closest("thead") || e.closest("[class*='Header']")) return false;
        const txt = (e.innerText || "").trim().replace(/\s+/g, " ");
        return txt.length > 0 && re.test(txt);
      });
      if (!rows.length) return null;
      const row = rows[0];
      const r = row.getBoundingClientRect();
      return {
        x: Math.round(r.x + Math.min(240, r.width / 2)),
        y: Math.round(r.y + r.height / 2),
        text: (row.innerText || "").trim().replace(/\s+/g, " ").slice(0, 120),
        matches: rows.length,
      };
    },
    matchRe,
    { timeout: 8000 }
  );

  if (!rowTarget) {
    return { ok: false, error: "refer_row_not_found", query, match: String(match || ""), fieldid: fid, before };
  }

  await page.mouse.click(rowTarget.x, rowTarget.y, { label: "select refer row" });
  const selection = await waitForCondition(page, () => {
    const modal = [...document.querySelectorAll(".wui-modal-content, .wui-dialog")].filter(m =>
      m.getBoundingClientRect().width > 300 && getComputedStyle(m).visibility !== "hidden").at(-1);
    if (!modal) return "closed";
    const button = [...modal.querySelectorAll("button")].find(b => /^(Confirm|OK|确定|确认)$/i.test(b.innerText.trim()) &&
      b.getBoundingClientRect().width && !b.disabled);
    return button ? "confirm" : null;
  }, undefined, { timeout: 1000, interval: 50 });
  if (selection === "confirm") {
    await clickVisible(page, { selector: ".wui-modal-content button:not(:disabled), .wui-dialog button:not(:disabled)",
      text: /^(Confirm|OK|确定|确认)$/i, label: "confirm refer selection", timeout: 500 });
  } else if (!selection) {
    // Resolve the row again; its old coordinates may now belong to the form underneath.
    await clickVisible(page, { selector: ".wui-modal-content tbody tr, .wui-dialog tbody tr, .wui-modal-content [role=row], .wui-dialog [role=row]",
      text: new RegExp(matchRe.source, matchRe.flags), index: 0, dblclick: true, timeout: 400 });
  }

  const closed = await waitForCondition(
    page,
    () => ![...document.querySelectorAll(".wui-modal-content, .wui-dialog")].some((m) => m.getBoundingClientRect().width > 300 && getComputedStyle(m).visibility !== "hidden"),
    undefined,
    { timeout: 6000, interval: 55 }
  );
  const after = closed && fid ? await poll(async () => {
    const current = await readVal();
    if (!current || (current === before && !new RegExp(matchRe.source, matchRe.flags).test(current))) return null;
    return current;
  }, { timeout: 3000, interval: 55 }) : null;
  const ok = !!closed && (!fid || !!after) && await waitIdle(page, { timeout: 6000, quietMs: 0 });
  return {
    ok, ...(!ok ? { error: !closed ? "refer_modal_not_closed" : fid && !after ? "refer_value_missing" : "refer_busy" } : {}),
    fieldid: fid, before, after,
    matchedRow: rowTarget.text,
    modalClosed: !!closed,
  };
}

/**
 * Edit a single cell in a YonBIP MDF `fixedDataTable` grid (`div[childrenfield="${gridField}"]`).
 */
export async function fillGridCell(page, {
  gridField = "expensebillbs",
  rowIndex = 0,
  columnKey,
  value,
  isRefer = false,
  referMatch = null,
  query = null,
  timeout = 12000,
} = {}) {
  if (!columnKey) throw new Error("fillGridCell requires columnKey");

  const locateCell = () =>
    page.evaluate(
      ({ gridField, rowIndex, columnKey }) => {
        const grid = document.querySelector(`div[childrenfield="${gridField}"]`) || document;
        // Prefer exact fieldid pattern first
        const exact = grid.querySelector(`[fieldid*="${gridField}|${columnKey}|${rowIndex}"]`);
        let cell = exact && exact.offsetParent !== null ? exact : null;
        if (!cell) {
          const cells = [...grid.querySelectorAll(`.columnkey-${columnKey}`)].filter((c) => {
            const r = c.getBoundingClientRect();
            return c.offsetParent !== null && r.width > 10 && r.height > 14 && !c.closest("[class*='Header']");
          });
          // Deduplicate by y-band
          const unique = [];
          for (const c of cells) {
            const y = Math.round(c.getBoundingClientRect().y / 10);
            if (!unique.some((u) => Math.round(u.getBoundingClientRect().y / 10) === y)) unique.push(c);
          }
          cell = unique[rowIndex] || null;
        }
        if (!cell) return null;
        cell.scrollIntoView({ block: "center", inline: "center" });
        const r = cell.getBoundingClientRect();
        return {
          x: Math.round(r.x + r.width / 2),
          rightX: Math.round(r.right - 12),
          y: Math.round(r.y + r.height / 2),
          w: Math.round(r.width),
          h: Math.round(r.height),
          text: (cell.innerText || "").trim().slice(0, 80),
          fieldid: cell.getAttribute("fieldid") || null,
        };
      },
      { gridField, rowIndex, columnKey }
    );

  const cell = await poll(locateCell, { timeout, interval: 70 });
  if (!cell) {
    return { ok: false, error: "grid_cell_not_found", gridField, rowIndex, columnKey };
  }

  // Activate cell editor (click right side for refer icon or center for text/number)
  const clickX = isRefer ? cell.rightX : cell.x;
  await page.mouse.click(clickX, cell.y, { label: `edit ${columnKey}[${rowIndex}]` });

  if (isRefer) {
    // Check if smart-search popover or modal opened; if not, double-click cell and try icon
    const openedPop = await waitForCondition(
      page,
      () => {
        if (document.querySelector(".wui-popover.smart-search-popover")) return "popover";
        if ([...document.querySelectorAll(".wui-modal-content, .wui-dialog")].some((m) => m.getBoundingClientRect().width > 300 && getComputedStyle(m).visibility !== "hidden")) return "modal";
        return null;
      },
      undefined,
      { timeout: 2000 }
    );
    if (!openedPop) {
      await page.mouse.click(cell.x, cell.y);
      await sleep(80);
      await page.mouse.click(cell.x, cell.y);
      await sleep(400);
      // Click any refer icon inside active cell
      await clickVisible(page, {
        selector: `div[childrenfield="${gridField}"] [fieldid*="_canzhaoSingle"], div[childrenfield="${gridField}"] .wui-input-suffix, div[childrenfield="${gridField}"] .icon-canzhao`,
        label: `open cell refer ${columnKey}`,
        timeout: 2000,
      });
    }
    // If smart-search popover appeared, click "Open Reference Popup Window"
    await clickVisible(page, {
      selector: ".wui-popover.smart-search-popover a, .wui-popover.smart-search-popover span, .wui-popover.smart-search-popover div",
      text: /Open Reference Popup Window|打开参照/i,
      label: "open reference popup",
      timeout: 1500,
    });
    const refRes = await pickRefer(page, {
      query: query ?? value,
      match: referMatch ?? value,
      alreadyOpen: true,
      timeout,
    });
    const afterCell = await locateCell();
    return { ok: refRes.ok, before: cell.text, after: afterCell?.text ?? null, refer: refRes };
  }

  // Only type into an active editor at the selected cell.
  const editorReady = () => page.evaluate(({ x, y }) => {
    const el = document.activeElement;
    if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || el.readOnly || el.disabled) return false;
    const r = el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }, cell);
  if (!await poll(editorReady, { timeout: 400, interval: 50 })) {
    await page.mouse.click(cell.x, cell.y);
    await sleep(80);
    await page.mouse.click(cell.x, cell.y);
    if (!await poll(editorReady, { timeout: 1500, interval: 50 })) {
      return { ok: false, error: "grid_editor_not_focused", gridField, rowIndex, columnKey };
    }
  }
  await page.keyboard.press("Control+a");
  if (String(value) === "") await page.keyboard.press("Backspace");
  else await page.keyboard.insertText(String(value));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const confirmed = await committedValue(page, async () => (await locateCell())?.text, value, typeof value === "number");
  if (!confirmed) return { ok: false, error: "grid_value_not_committed", gridField, rowIndex, columnKey,
    before: cell.text, after: (await locateCell())?.text };
  if (!await waitIdle(page, { timeout: 6000, quietMs: 0 })) return { ok: false, error: "grid_busy" };
  return { ok: true, gridField, rowIndex, columnKey, before: cell.text, after: confirmed.actual };
}

/**
 * Click Save or Save as Draft (never Submit), auto-confirming the Draft Name modal when present,
 * and capture formal save API response + traceId + form errors.
 */
export async function saveAndReadback(page, { mode = "draft", draftName = null, timeout = 25000 } = {}) {
  if (mode !== "draft" && mode !== "save") {
    throw new Error(`Unsupported save mode "${mode}". Use "draft" or "save" (never submit).`);
  }
  const blocked = await reserveWrite(page, mode);
  if (blocked) return { ...blocked, mode };
  await markNet(page);
  const btnRegex = mode === "draft" ? /^(Save as Draft|暂存|保存草稿)$/i : /^(Save|保存)$/i;
  const clicked = await clickVisible(page, {
    selector: "button",
    text: btnRegex,
    label: mode === "draft" ? "Save as Draft" : "Save bill",
    timeout: 6000,
  });
  if (!clicked.ok) {
    await settleWrite(page, mode, "not_clicked");
    return { ok: false, mode, error: "save_button_not_found", nextAction: "inspect_active_form" };
  }

  // Handle YonBIP's "Draft Name" confirmation modal when clicking Save as Draft
  let draftModalHandled = false;
  if (mode === "draft") {
    const draftModal = await waitForCondition(
      page,
      () => {
        const net = (window.__egoKitNet || []).slice(window.__egoKitNetMark || 0);
        if (net.some((n) => /bill\/(save|add)|billtempdata|saveDraft/i.test(n.url || ""))) return { kind: "saved_directly" };
        const mods = [...document.querySelectorAll(".wui-modal-content, .wui-dialog")].filter((m) => m.offsetParent !== null && m.getBoundingClientRect().width > 200);
        const m = mods[mods.length - 1];
        if (!m) return null;
        const inp = m.querySelector('input[fieldid*="draftName"], input[placeholder*="Draft"], input');
        const okBtn = [...m.querySelectorAll("button")].find((b) => b.offsetParent !== null && /^(OK|Confirm|确定|保存)$/i.test((b.innerText || "").trim()));
        if (inp && okBtn) {
          return { kind: "draft_modal", fid: inp.getAttribute("fieldid") || "", defaultVal: inp.value || "" };
        }
        return null;
      },
      undefined,
      { timeout: 6000, interval: 250 }
    );

    if (draftModal && draftModal.kind === "draft_modal") {
      if (draftName && draftModal.fid) {
        try {
          await page.fill(`input[fieldid="${draftModal.fid}"]`, String(draftName));
        } catch {}
      }
      await markNet(page);
      await clickVisible(page, {
        selector: ".wui-modal-content button, .wui-dialog button",
        text: /^(OK|Confirm|确定|保存)$/i,
        label: "confirm draft name",
        timeout: 5000,
      });
      draftModalHandled = true;
    }
  }

  const outcome = await waitForCondition(
    page,
    (mode) => {
      const net = (window.__egoKitNet || []).slice(window.__egoKitNetMark || 0);
      const endpoint = mode === "draft" ? /\/(?:billtempdata\/save|saveDraft)\/?$/i : /\/bill\/(?:save|update)\/?$/i;
      const saveReq = net.filter(n => /^(POST|PUT|PATCH)$/i.test(n.method) && endpoint.test(n.url.split("?")[0]));
      const toasts = [...document.querySelectorAll(".wui-message, .wui-notification, .toast, [class*='message-notice']")]
        .filter((e) => e.offsetParent !== null)
        .map((e) => (e.innerText || "").trim())
        .filter(Boolean);
      const formErrors = [...document.querySelectorAll(".wui-form-item-error, [class*='error-tip'], .error-message")]
        .filter((e) => e.offsetParent !== null)
        .map((e) => (e.innerText || "").trim())
        .filter(Boolean);
      if (saveReq.length > 0 || formErrors.length > 0) {
        return { saveReq: saveReq.slice(-6), toasts: toasts.slice(0, 8), formErrors: formErrors.slice(0, 10) };
      }
      return null;
    },
    mode,
    { timeout, interval: 350 }
  );
  await waitIdle(page, { timeout: 8000, quietMs: 500 });

  const billCode = await page.evaluate(() => {
    const el = [...document.querySelectorAll('input[fieldid$="|code"], [fieldid$="|code"]')].find(e => e.offsetParent !== null);
    return el?.value || (el?.innerText || "").trim() || null;
  });

  const response = outcome?.saveReq.at(-1);
  const acknowledged = response?.status === 200 && String(response.code) === "200" && !outcome.formErrors.length;
  const rejected = !response && outcome?.formErrors.length;
  const state = acknowledged ? "acknowledged" : rejected ? "rejected" : "needs_verification";
  await settleWrite(page, mode, state);
  return {
    ok: acknowledged, state,
    nextAction: acknowledged ? (mode === "draft" ? "reopen_draft" : "reopen_same_bill")
      : rejected ? "correct_input_or_prerequisite" : "verify_original_read_only",
    responseCode: response?.code ?? null, traceId: response?.traceId ?? null,
    mode,
    draftModalHandled,
    billCode,
    ...(outcome || { saveReq: [], toasts: [], formErrors: [] }),
    allNet: await readNet(page, { urlPattern: /bill|save|draft|tempdata/i, limit: 10 }),
  };
}

// String expectations preserve identifiers and leading zeroes. Numbers compare formatted amounts.
async function waitForFields(page, { billNo, expectedCode, expectedFields = {}, timeout = 8000, requireCode = false }) {
  if (!billNo || (!requireCode && !Object.keys(expectedFields).length)) return null;
  return waitForCondition(page, ({ billNo, expectedCode, expectedFields, requireCode }) => {
    const visible = el => el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== "hidden";
    if ([...document.querySelectorAll(".wui-modal-content, .wui-dialog, .wui-spin-spinning, .loading-mask, .mdf-loading, .u-loading-backdrop")].some(visible)) return null;
    const read = key => {
      const els = [...document.querySelectorAll(`[fieldid="${billNo}|${key}"]`)].filter(visible);
      if (els.length !== 1) return null;
      const el = els[0];
      return el.value ?? el.querySelector("input,textarea")?.value ?? el.innerText.trim();
    };
    const code = requireCode ? read("code") : null;
    if (requireCode && (!code || (expectedCode != null && code !== String(expectedCode)))) return null;
    const values = {};
    for (const [key, expected] of Object.entries(expectedFields)) {
      values[key] = read(key);
      const actual = values[key];
      if (actual == null) return null;
      if (typeof expected === "number") {
        const amount = actual.trim();
        if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount) ||
            Number(amount.replaceAll(",", "")) !== expected) return null;
      } else if (actual !== String(expected)) return null;
    }
    return { code, values };
  }, { billNo, expectedCode, expectedFields, requireCode }, { timeout, interval: 75 });
}

/**
 * Reopen a saved draft from the list page via `More -> Draft -> Use` for independent readback.
 */
export async function reopenDraft(page, {
  match, billNo = "znbzbx_expensebill", timeout = 25000, expectedCode, expectedFields = {},
} = {}) {
  const more = await clickVisible(page, {
    selector: "button, .wui-dropdown-trigger", text: /^(More|更多)$/i, label: "open More menu", timeout: 6000,
  });
  if (!more.ok) return { ok: false, step: "open_more" };
  const draftItem = await clickVisible(page, {
    selector: ".wui-dropdown-menu li, .wui-dropdown-menu-item, [role='menuitem']",
    text: /^(Draft|草稿|暂存列表)$/i, label: "open Draft list", timeout: 5000, interval: 60,
  });
  if (!draftItem.ok) return { ok: false, step: "open_draft_menu" };

  const usePt = await waitForCondition(page, (rx) => {
    const vis = el => el.getBoundingClientRect().width > 5 && getComputedStyle(el).visibility !== "hidden";
    const modal = [...document.querySelectorAll(".wui-modal-content, .wui-dialog")].filter(vis).at(-1);
    if (!modal || [...modal.querySelectorAll(".wui-spin-spinning, .loading-mask")].some(vis)) return null;
    const re = new RegExp(rx.source, rx.flags);
    const rows = [...modal.querySelectorAll("[role='row'], tr, .wui-table-row")]
      .filter(row => vis(row) && !row.closest("thead") && re.test(row.innerText || ""));
    const buttons = new Set(rows.flatMap(row => [...row.querySelectorAll("a, span, button")]
      .filter(el => vis(el) && /^(Use|使用|打开)$/i.test(el.innerText.trim()))
      .map(el => el.closest("a,button") || el)));
    if (buttons.size > 1) return { ambiguous: true, count: buttons.size };
    const [use] = buttons;
    if (!use || use.disabled) return null;
    use.scrollIntoView({ block: "center", inline: "center" });
    const r = use.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
      rowText: rows[0].innerText.trim().replace(/\s+/g, " ").slice(0, 140) };
  }, toRegexSpec(match || "."), { timeout: 12000, interval: 65 });
  if (!usePt) return { ok: false, step: "find_draft_use", match: String(match || "") };
  if (usePt.ambiguous) return { ok: false, step: "find_draft_use", error: "ambiguous_draft", count: usePt.count };
  await page.mouse.click(usePt.x, usePt.y, { label: "click Use draft" });

  const reopened = await waitForFields(page, { billNo, expectedCode, expectedFields, timeout, requireCode: true });
  if (!reopened) return { ok: false, step: "reopen_draft", error: "draft_not_confirmed", rowText: usePt.rowText };
  return { ok: true, rowText: usePt.rowText, ...reopened };
}

// This function is serialized by Ego. Resolve the view afresh on every read:
// the workbench can keep the old list and its VM alive behind a voucher.
function mdfSnapshot({ headerFields = [], headerLabels = [], stateKeys = [], gridField, maxRows = 10, billNo, targetCode }) {
  // A non-MDF view or a different SDK version must not break ordinary DOM inspection.
  try {
    return readActiveModel();
  } catch {
    return { available: false, reason: "model_read_failed" };
  }
  function readActiveModel() {
    const visible = el => {
      const rect = el.getBoundingClientRect();
      const style = el.ownerDocument.defaultView.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility === "visible" && style.opacity !== "0";
    };
    const tabs = [...document.querySelectorAll('li.active[id$="-nav"]')].filter(visible);
    if (tabs.length > 1) return { available: false, reason: "ambiguous_tab" };
    const service = tabs[0]?.id.slice(0, -4);
    const host = service ? document.getElementById(service) : document;
    if (!host || (service && !visible(host))) return null;
    const frame = host.tagName === "IFRAME" ? host : null;
    const doc = frame ? frame.contentDocument : document;
    if (!doc) return { available: false, reason: "inaccessible_frame" };
    const root = frame ? doc : host;
    const win = doc.defaultView;
    const utils = win.cb?.utils;
    if (!utils) return null;

    // YonCode MDF SDK: utils.getActiveVm / getVmByServiceCode. In embedded
    // pages the registry can be empty. Only use an already exposed bill-specific
    // handle backed by visible controls, never the global last-opened "yya".
    const mounted = [...root.querySelectorAll("[fieldid]")];
    const controls = mounted.filter(visible);
    const ids = new Set(controls.map(el => el.getAttribute("fieldid").split("|")[0]));
    let vm = utils.getActiveVm?.();
    let source = "getActiveVm";
    if (!vm && service) {
      vm = utils.getVmByServiceCode?.(service);
      source = "getVmByServiceCode";
    }
    if (!vm) {
      const candidates = [...ids].filter(id => win["yya_" + id]?.getParams?.()?.billNo === id);
      if (candidates.length > 1) return { available: false, reason: "ambiguous_model" };
      if (!candidates.length) return null;
      vm = win["yya_" + candidates[0]];
      source = "yya_bill";
    }
    const params = vm?.getParams?.();
    if (!params?.billNo) return null;
    const name = params.billNo;
    const url = new URL(doc.URL);
    const bound = [params.diworkCode, params.serviceInfo?.serviceCode, frame && url.searchParams.get("serviceCode")];
    if (!ids.has(name) || (billNo && name !== billNo) || (service && bound.some(id => id && id !== service))) {
      return { available: false, reason: "model_mismatch" };
    }
    const framePath = frame ? "0/" + [...document.querySelectorAll("iframe")].indexOf(frame) : "0";
    const info = {
      available: true, source, framePath, service: service || params.diworkCode,
      billNo: name, billType: params.billType, mode: params.mode,
      template: params.tplid, transaction: params.transtype || url.searchParams.get("transtype"),
    };
    const list = /list$/i.test(params.billType);
    const grid = list ? vm.getGridModel?.() : (gridField && vm.get(gridField));
    if (grid?.getRowsCount) info.rowCount = grid.getRowsCount();
    info.actions = controls.filter(el => el.tagName === "BUTTON" && !el.disabled &&
      el.getAttribute("fieldid").startsWith(name + "|") && el.innerText.trim())
      .slice(0, 12).map(el => ({ fieldid: el.getAttribute("fieldid"), text: el.innerText.trim().slice(0, 60) }));
    if (list) {
      info.links = [];
      for (const el of controls) {
        const fieldid = el.getAttribute("fieldid");
        if (!fieldid.startsWith(name + "|code|")) continue;
        const match = fieldid.match(/\|(\d+)_alink$/);
        const code = el.innerText.trim();
        if (!match || !code || (targetCode && code !== targetCode) || !el.matches('a,[role="link"]')) continue;
        // A virtualized row can be recycled before the new data is painted.
        if (String(grid?.getCellValue?.(Number(match[1]), "code") ?? "") !== code) continue;
        info.links.push({ code, fieldid });
      }
      if (!targetCode) {
        info.links = info.links.slice(0, maxRows);
        if (info.links.length) info.next = "bip.openBill(code)";
      }
      return info;
    }

    const status = controls.filter(el => el.getAttribute("fieldid") === name + "|Toolbar|toolbarTag");
    if (status.length === 1) info.statusText = status[0].innerText.trim().slice(0, 100);
    info.fields = {};
    const keys = new Set(["code", ...headerFields.map(k => k.replace(name + "|", ""))]);
    const byLabel = new Set();
    const discover = keys.size === 1 || (keys.size === 2 && keys.has("vouchdate"));
    if (headerLabels.length || discover) {
      // Index the full visible header before clipping the discovery preview.
      // Hidden title text can explain a miss. Never resolve its value control.
      const normalize = text => text.trim().replace(/\s+/g, " ");
      const preview = new Map();
      const index = new Map();
      const hidden = new Map();
      const shown = new Set(controls);
      let visibleCount = 0;
      for (const el of headerLabels.length ? mounted : controls) {
        const id = el.getAttribute("fieldid");
        if (!id.startsWith(name + "|") || !id.endsWith("_tips") || id.split("|").length !== 2) continue;
        if (!shown.has(el)) {
          const text = normalize(el.textContent || "");
          hidden.set(text, (hidden.get(text) || 0) + 1);
          continue;
        }
        const key = id.slice(name.length + 1, -5);
        const text = el.innerText.trim();
        preview.set(key, text.slice(0, 100));
        if (!text || !headerLabels.length) continue;
        visibleCount++;
        const label = normalize(text);
        if (!index.has(label)) index.set(label, []);
        index.get(label).push(key);
      }
      if (headerLabels.length) {
        info.visibleLabelCount = visibleCount;
        info.labelMatches = Object.fromEntries(headerLabels.map(label => {
          const text = normalize(label);
          const matches = index.get(text);
          const counts = { visibleCount: matches?.length || 0, hiddenCount: hidden.get(text) || 0 };
          if (!matches) {
            const status = counts.hiddenCount ? "hidden" : index.size ? "not_visible" : "unavailable";
            // Preserve the exact miss. A printed colon is a separate spelling,
            // not permission to select a field or reveal its value.
            const variants = status === "not_visible" && !/[:：]$/.test(text)
              ? [text + ":", text + "："].filter(name => index.has(name))
                .map(name => ({ label: name, visibleCount: index.get(name).length, hiddenCount: hidden.get(name) || 0 }))
              : [];
            return [label, { status, ...counts, ...(variants.length ? { variants } : {}) }];
          }
          if (matches.length !== 1) return [label, { status: "ambiguous", ...counts, keys: [...new Set(matches)] }];
          const key = matches[0];
          byLabel.add(key);
          return [label, { key, status: "matched", ...counts }];
        }));
      }
      if (!headerLabels.length || Object.values(info.labelMatches).some(m => m.status === "not_visible")) {
        if (!headerLabels.length) info.fieldNames = [...preview.keys()].slice(0, 36);
        info.fieldLabels = Object.fromEntries([...preview].slice(0, 36));
        if (preview.size > 36) info.moreLabels = true;
      }
    }
    for (const key of new Set([...keys, ...stateKeys, ...byLabel])) {
      const model = vm.get(key);
      if (!model?.getState) continue;
      const fid = name + "|" + key;
      const nodes = controls.filter(el => [fid, fid + "_text"].includes(el.getAttribute("fieldid")));
      const el = nodes.length === 1 ? nodes[0] : null;
      const label = controls.find(node => node.getAttribute("fieldid") === fid + "_tips");
      const nullable = model.getState("bIsNull");
      const field = {
        caption: model.getState("cShowCaption"), control: model.getState("cControlType"),
        ...(label?.innerText.trim() ? { pageLabel: label.innerText.trim().slice(0, 100) } : {}),
        readOnly: model.getReadOnly?.(), disabled: model.getDisabled?.(),
        required: typeof nullable === "boolean" ? !nullable : null, rendered: !!el,
        ...(nodes.length > 1 ? { ambiguous: true } : {}),
      };
      // Never export whole records, hidden fields or raw reference objects.
      if (!keys.has(key) && !byLabel.has(key)) field.stateOnly = true;
      else if (el && el.type !== "password" && !el.querySelector('input[type="password"]')) {
        field.display = String(el.value ?? el.innerText ?? "").trim().slice(0, 160);
        const value = keys.has(key) ? model.getValue?.() : undefined;
        if (typeof value === "string") field.value = value.slice(0, 160);
        else if (["boolean", "number"].includes(typeof value)) field.value = value;
      }
      info.fields[key] = field;
    }
    for (const match of Object.values(info.labelMatches || {})) {
      if (!match.key) continue;
      const field = info.fields[match.key];
      if (field?.ambiguous) match.status = "ambiguous";
      else if (field?.display == null) match.status = "unreadable";
    }
    return info;
  }
}

async function readMdf(page, options) {
  return page.evaluate(mdfSnapshot, options);
}

// A collapsed workbench still mounts every leaf. Never click a hidden copy.
async function menuTarget({ menu, labels, serviceCode, domain, stage, employee }) {
  const sidebar = document.querySelector('[class*="sideBar"]');
  const shown = sidebar && sidebar.getBoundingClientRect().x >= 0 && sidebar.offsetWidth;
  let workbench;
  if (employee && stage !== "toggle") {
    if (typeof window.diworkContext !== "function") return null;
    const ctx = await window.diworkContext();
    if (!ctx?.userid || !ctx.tenantid || !ctx.username || ctx.ext?.admin == null) return null;
    if (ctx.userid !== employee.userId || ctx.tenantid !== employee.tenantId) return { error: "employee_identity_mismatch" };
    if (ctx.ext.admin !== false) return { error: "employee_not_confirmed" };
    const department = document.querySelector('[class*="userDepartment"]')?.innerText?.trim();
    const title = document.title.trim();
    if (!department || !title) return null;
    workbench = { name: ctx.username, tenantId: ctx.tenantid, admin: false, title, department };
    const normalize = text => text.trim().replace(/\s+/g, " ").toLowerCase();
    const actual = normalize(title), prefix = normalize(employee.title);
    if (normalize(ctx.username) !== normalize(employee.name)) return { error: "employee_name_mismatch", workbench };
    if (normalize(department) !== normalize(employee.department)) return { error: "employee_department_mismatch", workbench };
    if (actual !== prefix && !(actual.startsWith(prefix) && /^[\s,，(（-]/.test(actual.slice(prefix.length)))) {
      return { error: "workbench_title_mismatch", workbench };
    }
  }
  const point = el => {
    if (!el?.offsetWidth) return null;
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const b = el.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2;
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  };
  if (stage === "toggle") {
    if (shown) return { opened: true };
    return point(document.querySelector('[class*="menuWrap"]'));
  }
  if (!sidebar || (!shown && stage !== "inspect")) return null;
  const names = (labels?.length ? labels : [menu]).map(label => label.trim().toLowerCase());
  const entries = [...sidebar.querySelectorAll(".service-node .new-node-name")]
    .filter(el => names.includes(el.textContent.trim().toLowerCase()))
    .map(el => ({ el, id: el.closest(".service-node").id.replace(/^(recent|degree\w+)-/, "") }))
    .filter(({ id }) => id && (!serviceCode || id === serviceCode));
  if (new Set(entries.map(item => item.id)).size > 1) return { error: "ambiguous_menu" };
  if (stage === "inspect") {
    const item = entries[0];
    return item ? { workbench: { ...workbench, menu: item.el.textContent.trim(), serviceCode: item.id } }
      : { error: "menu_not_visible", workbench };
  }
  for (const { el, id } of entries) {
    const pt = point(el);
    if (pt) return { ...pt, id, label: el.textContent.trim() };
  }
  if (stage === "domain" && domain) {
    const item = [...sidebar.querySelectorAll(".domain-item-text")]
      .find(el => el.offsetWidth && el.innerText.trim() === domain);
    const pt = point(item);
    if (pt) return { ...pt, domain };
  }
  return null;
}

// A mounted menu is evidence of an entry, not a click or a loaded list.
export async function inspectEmployee(page, input) {
  if (!input.employee || !input.menu) throw new TypeError("inspectEmployee requires employee and menu");
  const session = await checkSession(page);
  if (!session.ok || session.blockedByDialog) return { ok: false, error: session.ok ? "native_dialog" : "session_expired" };
  let last;
  const result = await poll(async () => {
    last = await page.evaluate(menuTarget, { ...input, stage: "inspect" });
    // The header can paint before the employee leaves are mounted.
    return last?.error === "menu_not_visible" ? null : last;
  }, { timeout: 8000, interval: 150 });
  if (!result || result.error) return { ok: false, ...(last || { error: "workbench_not_ready" }) };
  return { ok: true, workbench: result.workbench };
}

export async function openMenu(page, input) {
  const session = input.employee ? await inspectEmployee(page, input) : await checkSession(page);
  if (input.employee && !session.ok) return session;
  if (!session.ok || session.blockedByDialog) return { ok: false, error: session.ok ? "native_dialog" : "session_expired" };
  const entry = session.workbench;
  const route = entry ? { ...input, serviceCode: entry.serviceCode } : input;
  // The sidebar slides in and reflows when the selected domain changes.
  // Re-resolve the hit point, never repeat the click.
  const locate = stage => {
    let previous;
    return poll(async () => {
      const current = await page.evaluate(menuTarget, { ...route, stage });
      if (current?.error || current?.opened) return current;
      const stable = current && previous && current.id === previous.id &&
        current.x === previous.x && current.y === previous.y;
      previous = current;
      return stable && current;
    }, { timeout: 5500, interval: 120 });
  };
  const toggle = await locate("toggle");
  if (!toggle) return { ok: false, error: "workbench_not_ready" };
  if (!toggle.opened) await page.mouse.click(toggle.x, toggle.y, { label: "Open workbench menu" });
  let item = await locate("domain");
  if (item?.domain) {
    await page.mouse.click(item.x, item.y, { label: item.domain });
    item = await locate("leaf");
  }
  if (!item?.id) return { ok: false, error: item?.error || "menu_not_visible" };
  await page.mouse.click(item.x, item.y, { label: item.label });
  const evidence = entry ? { workbench: { ...entry, menu: item.label } } : {};
  const mdf = await poll(async () => {
    const view = await readMdf(page, input);
    return view?.available && view.service === item.id && view.links ? view : null;
  }, { timeout: 12000, interval: 150 });
  if (!mdf) {
    const actual = await readMdf(page, {});
    return { ok: false, error: "target_list_not_confirmed", service: item.id, ...evidence,
      activeService: actual?.service, reason: actual?.reason };
  }
  if (!input.billCode) return { ok: true, mdf, ...evidence };
  const result = await openBill(page, input.billCode, { ...input, expectedService: item.id });
  return { ...result, service: item.id, ...evidence };
}

/** Open exactly one rendered listing link and independently check the new card. */
export async function openBill(page, code, { headerFields = [], headerLabels, stateKeys, gridField, timeout = 8000, expectedService } = {}) {
  if (typeof code !== "string" || !code.trim()) throw new TypeError("openBill requires a document number");
  if (!Number.isFinite(timeout) || timeout <= 0) throw new TypeError("openBill requires a positive timeout");
  const session = await checkSession(page);
  if (!session.ok || session.blockedByDialog) {
    return { ok: false, error: session.ok ? "native_dialog" : "session_expired" };
  }
  // A mounted list toolbar can precede the first batch of grid rows.
  const deadline = Date.now() + timeout;
  let list;
  await poll(async () => {
    const current = await readMdf(page, { targetCode: code });
    const service = expectedService || list?.service;
    if (service && current?.service && current.service !== service) {
      list = { reason: "tab_changed" };
      return true;
    }
    if (current) list = current;
    return current?.reason || current?.fields || current?.links?.length;
  }, { timeout, interval: 120 });
  if (!list?.links) return { ok: false, error: list?.reason || "not_mdf_list" };
  if (list.links.length !== 1) {
    return { ok: false, error: list.links.length ? "ambiguous_bill" : "bill_not_visible" };
  }
  const { fieldid } = list.links[0];
  const locatorUrl = new URL("./ys-locate.mjs", import.meta.url);
  locatorUrl.search = new URL(import.meta.url).search;
  const opts = { framePath: list.framePath, scope: '[fieldid="' + fieldid + '"]', reveal: false };
  const click = page.ys?.click ?? (await import(locatorUrl)).click.bind(null, page);
  const hit = await click(code, opts);
  if (!hit.clicked) return { ok: false, error: hit.reason || "link_not_clicked" };
  let last, previous;
  const verified = await poll(async () => {
    last = await readMdf(page, { headerFields: ["vouchdate", ...headerFields], headerLabels, stateKeys, gridField });
    const number = last?.fields?.code;
    if (last?.service !== list.service || number?.display !== code || number.value !== code ||
        Object.values(last.fields).some(f => f.value != null && f.value !== "" && f.display === "--") ||
        (list.transaction && list.transaction !== last.transaction)) {
      previous = undefined;
      return false;
    }
    // Card number can render before amount/date controls have finished formatting.
    const snapshot = JSON.stringify(last);
    const stable = snapshot === previous;
    previous = snapshot;
    return stable;
  }, { timeout: deadline - Date.now(), interval: 120 });
  return verified ? { ok: true, code, mdf: last } :
    { ok: false, error: "detail_not_confirmed", clicked: true, nextAction: "inspect_current_page" };
}

/**
 * Compact DOM state snapshot (replaces screenshot + Read PNG loops for routine verification).
 */
export async function inspectFormCompact(page, {
  billNo = null,
  headerFields = [],
  headerLabels = [],
  gridField = null,
  maxRows = 10,
  autoAcceptDialog = false,
} = {}) {
  const sess = await checkSession(page, { autoAcceptDialog });
  if (!sess.ok) return { sessionOk: false, nextAction: "stop_session_expired" };
  if (sess.blockedByDialog) {
    return { sessionOk: true, nextAction: "handle_native_dialog", blockedByDialog: true, nativeDialog: sess.nativeDialog, url: sess.url };
  }
  const state = await page.evaluate(
    ({ billNo, headerFields, gridField, maxRows }) => {
      const activeTabs = [...document.querySelectorAll(".wui-tabs-tab, [role='tab']")]
        .filter((t) => t.offsetParent !== null)
        .map((t) => ({
          text: (t.innerText || "").trim().slice(0, 40),
          active: /active/i.test(t.className || "") || t.getAttribute("aria-selected") === "true",
        }))
        .slice(0, 10);

      // Header inputs with fieldid
      const header = {};
      const fieldEls = [...document.querySelectorAll("input[fieldid], textarea[fieldid]")].filter((e) => e.offsetParent !== null);
      for (const el of fieldEls) {
        const fid = el.getAttribute("fieldid") || "";
        if (!fid || /_\w+$/.test(fid)) continue;
        if (billNo && !fid.startsWith(billNo + "|")) continue;
        const parts = fid.split("|");
        if (parts.length !== 2) continue; // skip grid cell inputs
        const key = parts[1];
        if (headerFields.length && !headerFields.includes(key) && !headerFields.includes(fid)) continue;
        const val = (el.value || "").trim();
        if (headerFields.length || val) header[key] = val.slice(0, 120);
      }

      // Grids
      const grids = {};
      const gridEls = gridField
        ? [document.querySelector(`div[childrenfield="${gridField}"]`)].filter(Boolean)
        : [...document.querySelectorAll("div[childrenfield]")].filter((g) => g.offsetParent !== null).slice(0, 3);

      for (const g of gridEls) {
        const gName = g.getAttribute("childrenfield") || "grid";
        const cellNodes = [...g.querySelectorAll('[class*="columnkey-"]')].filter((c) => {
          const r = c.getBoundingClientRect();
          return c.offsetParent !== null && r.width > 5 && r.height > 14 && !c.closest("[class*='Header']");
        });
        const byY = new Map();
        for (const c of cellNodes) {
          const m = (c.className || "").match(/columnkey-([^\s]+)/);
          if (!m) continue;
          const yBand = Math.round(c.getBoundingClientRect().y / 12) * 12;
          if (!byY.has(yBand)) byY.set(yBand, {});
          const txt = (c.innerText || c.querySelector("input")?.value || "").trim().replace(/\s+/g, " ");
          if (txt) byY.get(yBand)[m[1]] = txt.slice(0, 80);
        }
        grids[gName] = [...byY.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, row]) => row)
          .filter((row) => Object.keys(row).length > 0)
          .slice(0, maxRows);
      }

      const buttons = [...document.querySelectorAll("button")]
        .filter((b) => b.offsetParent !== null && b.getBoundingClientRect().width > 10)
        .map((b) => (b.innerText || "").trim())
        .filter(Boolean)
        .slice(0, 20);

      const modals = [...document.querySelectorAll(".wui-modal-content, .wui-dialog")]
        .filter((m) => m.offsetParent !== null && m.getBoundingClientRect().width > 120)
        .map((m) => (m.innerText || "").trim().replace(/\s+/g, " ").slice(0, 200))
        .slice(0, 3);

      const toasts = [...document.querySelectorAll(".wui-message, .wui-notification, .wui-form-item-error")]
        .filter((e) => e.offsetParent !== null)
        .map((e) => (e.innerText || "").trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .slice(0, 8);

      return { activeTabs, header, grids, buttons, modals, toasts };
    },
    { billNo, headerFields, gridField, maxRows }
  );

  const mdf = await readMdf(page, { billNo, headerFields, headerLabels, gridField, maxRows });
  return { sessionOk: sess.ok, url: sess.url, ...state, mdf,
    nextAction: state.modals.length ? "inspect_modal" : state.toasts.length ? "check_messages" : "verify_form_values" };
}

/**
 * Open any YonBIP flagship service directly by `serviceCode` or by searching `query`
 * against `/iuap-apcom-workbench/manager/service/getServiceForPage` (avoids 10+ menu-probing scripts).
 */
export async function openService(page, {
  serviceCode = null,
  query = null,
  baseUrl = "https://global.yonyoucloud.com/",
  timeout = 25000,
} = {}) {
  const t0 = Date.now();
  await installNetHook(page);

  const curUrl = await page.url();
  if (!curUrl || !curUrl.includes("yonyoucloud.com")) {
    await safeGoto(page, baseUrl, { waitUntil: "domcontentloaded", timeout });
    await waitIdle(page, { timeout: 15000 });
  }

  const sess = await checkSession(page);
  if (!sess.ok) {
    return { ok: false, blocker: "session_expired", ...sess, elapsedMs: Date.now() - t0 };
  }

  let resolvedCode = serviceCode;
  let matches = [];
  if (!resolvedCode && query) {
    const resp = await page.fetch(
      `${baseUrl.replace(/\/$/, "")}/iuap-apcom-workbench/manager/service/getServiceForPage?pageSize=2000&pageIndex=0`,
      { method: "GET" }
    );
    if (resp && resp.status === 200 && resp.body) {
      try {
        const j = JSON.parse(typeof resp.body === "string" ? resp.body : JSON.stringify(resp.body));
        const arr = j.data?.recordList || j.data?.rows || (Array.isArray(j.data) ? j.data : []);
        const rx = query instanceof RegExp ? query : new RegExp(String(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        matches = arr
          .filter((x) => rx.test([x.serviceCode, x.name, x.serviceName, x.label, x.enName].filter(Boolean).join(" ")))
          .slice(0, 10)
          .map((x) => ({ serviceCode: x.serviceCode || x.code, name: x.serviceName || x.name || x.label }));
        if (matches.length) resolvedCode = matches[0].serviceCode;
      } catch {}
    }
  }

  if (!resolvedCode) {
    return { ok: false, error: "service_not_found", query: String(query || ""), matches, elapsedMs: Date.now() - t0 };
  }

  await markNet(page);
  const viaHandler = await page.evaluate((code) => {
    try {
      if (window.handlers && typeof window.handlers.openService === "function") {
        window.handlers.openService({ serviceCode: code, type: { needSkipFilter: true } });
        return { ok: true, method: "handlers.openService" };
      }
      return { ok: false, reason: "no_handlers" };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }, resolvedCode);

  if (!viaHandler.ok) {
    const targetUrl = `${baseUrl.replace(/\/$/, "")}/#/service/${encodeURIComponent(resolvedCode)}`;
    await safeGoto(page, targetUrl, { waitUntil: "domcontentloaded", timeout });
  }

  await waitIdle(page, { timeout: Math.min(timeout, 15000), quietMs: 600 });
  const ready = await waitForCondition(
    page,
    (code) => {
      const hasBtns = document.querySelectorAll("button").length > 0;
      const hasContent = (document.body?.innerText || "").trim().length > 40;
      return hasBtns && hasContent ? { url: location.href, code } : null;
    },
    resolvedCode,
    { timeout: Math.min(timeout, 15000), interval: 300 }
  );

  return {
    ok: !!ready,
    serviceCode: resolvedCode,
    method: viaHandler.ok ? viaHandler.method : "goto_hash",
    matches,
    url: await page.url(),
    net: await readNet(page, { limit: 8 }),
    elapsedMs: Date.now() - t0,
  };
}

/**
 * Generic compact snapshot for ANY YonBIP page (admin rules, lists, dialogs, forms) —
 * replaces one-off DOM probe scripts (`dom.mjs`, `cols.mjs`, `panes.mjs`) and screenshot polling.
 */
export async function inspectPageCompact(page, { maxRows = 10, maxButtons = 25, maxInputs = 30, autoAcceptDialog = false } = {}) {
  const sess = await checkSession(page, { autoAcceptDialog });
  if (!sess.ok) return { sessionOk: false, nextAction: "stop_session_expired" };
  if (sess.blockedByDialog) {
    return { sessionOk: true, nextAction: "handle_native_dialog", blockedByDialog: true, nativeDialog: sess.nativeDialog, url: sess.url };
  }
  const snap = await page.evaluate(
    ({ maxRows, maxButtons, maxInputs }) => {
      const vis = (el) => {
        if (!el) return false;
        if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
      };
      const clean = (s, n = 100) => String(s || "").trim().replace(/\s+/g, " ").slice(0, n);

      const activeTabs = [...document.querySelectorAll(".wui-tabs-tab, [role='tab']")]
        .filter(vis)
        .map((t) => ({
          text: clean(t.innerText, 40),
          active: /active/i.test(t.className || "") || t.getAttribute("aria-selected") === "true",
        }))
        .slice(0, 12);

      const buttons = [...document.querySelectorAll("button, [role='button']")]
        .filter(vis)
        .map((b) => ({ text: clean(b.innerText, 40), fieldid: b.getAttribute("fieldid") || undefined }))
        .filter((b) => b.text)
        .slice(0, maxButtons);

      const inputs = [...document.querySelectorAll("input, textarea, select")]
        .filter((i) => vis(i) && i.type !== "hidden")
        .map((i) => ({
          tag: i.tagName,
          type: i.type || undefined,
          fieldid: i.getAttribute("fieldid") || undefined,
          placeholder: clean(i.placeholder, 40) || undefined,
          value: clean(i.value, 60) || undefined,
        }))
        .slice(0, maxInputs);

      const modals = [...document.querySelectorAll(".wui-modal-content, .wui-dialog, [class*='drawer-body']")]
        .filter((m) => vis(m) && m.getBoundingClientRect().width > 160)
        .map((m) => ({
          text: clean(m.innerText, 240),
          buttons: [...m.querySelectorAll("button")].filter(vis).map((b) => clean(b.innerText, 30)).filter(Boolean).slice(0, 8),
          rows: [...m.querySelectorAll("[role='row'], tbody tr")].filter(vis).map((r) => clean(r.innerText, 120)).filter(Boolean).slice(0, 6),
        }))
        .slice(0, 3);

      const rows = [...document.querySelectorAll("[role='row'], tbody tr, .wui-table-row")]
        .filter((r) => vis(r) && !r.closest(".wui-modal-content, .wui-dialog") && !r.querySelector("th"))
        .map((r) => clean(r.innerText, 160))
        .filter(Boolean)
        .slice(0, maxRows);

      const toasts = [...document.querySelectorAll(".wui-message, .wui-notification, .wui-form-item-error, [class*='error-tip']")]
        .filter(vis)
        .map((e) => clean(e.innerText, 120))
        .filter(Boolean)
        .slice(0, 8);

      return { title: document.title, activeTabs, buttons, inputs, modals, rows, toasts };
    },
    { maxRows, maxButtons, maxInputs }
  );

  const mdf = await readMdf(page, { maxRows });
  return { sessionOk: sess.ok, url: sess.url, ...snap, mdf,
    nextAction: snap.modals.length ? "inspect_modal" : snap.toasts.length ? "check_messages" : "verify_active_tab" };
}

/**
 * Execute a declarative batch of steps inside one `.mjs` invocation, stopping immediately on
 * failure and attaching `inspectPageCompact(page)` so one script replaces 5–15 micro-scripts.
 *
 * Supported step `do` values:
 *   "goto" | "reload" | "clearDialogs" | "suppressBeforeUnload" |
 *   "service" | "openNew" | "openBill" | "click" | "header" | "refer" | "grid" |
 *   "save" | "reopenDraft" | "waitIdle" | "inspect" | "inspectForm" | "screenshot"
 */
export async function runSteps(page, steps, { stopOnError = true } = {}) {
  const trace = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const t0 = Date.now();
    let result;
    try {
      switch (step.do) {
        case "goto":
          result = await safeGoto(page, step.url, step);
          break;
        case "reload":
          result = await safeReload(page, step);
          break;
        case "clearDialogs":
          result = { ok: true, ...(await clearDialogs(page, step)) };
          break;
        case "suppressBeforeUnload":
          result = await suppressBeforeUnload(page, step);
          break;
        case "service":
          result = await openService(page, step);
          break;
        case "openNew":
          result = await openExpenseMenuAndNew(page, step);
          break;
        case "openBill":
          result = await openBill(page, step.code, step);
          break;
        case "premiumReadback": {
          const source = new URL("../procedures/premium-readbacks/probe.mjs", import.meta.url);
          source.search = new URL(import.meta.url).search;
          const { probe } = await import(source.href);
          result = await probe({ page, input: step });
          break;
        }
        case "click":
          result = await clickVisible(page, step);
          break;
        case "header":
          result = await setHeaderField(page, step);
          break;
        case "refer":
          result = await pickRefer(page, step);
          break;
        case "grid":
          result = await fillGridCell(page, step);
          break;
        case "waitFields": {
          const observed = await waitForFields(page, step);
          result = observed ? { ok: true, values: observed.values } :
            { ok: false, error: "expected_fields_not_ready", nextAction: "check_field_values" };
          break;
        }
        case "save":
          result = await saveAndReadback(page, step);
          break;
        case "reopenDraft":
          result = await reopenDraft(page, step);
          break;
        case "waitIdle":
          result = { ok: await waitIdle(page, step) };
          break;
        case "inspect":
        case "inspectForm": {
          const form = step.do === "inspectForm";
          const view = await (form ? inspectFormCompact : inspectPageCompact)(page, step);
          result = { ok: view.sessionOk, [form ? "form" : "page"]: view };
          if (!view.sessionOk) Object.assign(result, { error: "session_expired", nextAction: view.nextAction });
          break;
        }
        case "screenshot":
          result = { ok: true, path: await page.screenshot({ path: step.path }) };
          break;
        default:
          result = { ok: false, error: `unknown_step:${step.do}` };
      }
    } catch (err) {
      result = { ok: false, error: String(err) };
    }
    if (step.do === "save" && !result.ok && !result.nextAction) result.nextAction = "verify_original_read_only";
    const entry = { index: i, do: step.do, elapsedMs: Date.now() - t0, ...result };
    trace.push(entry);
    if (result?.ok === false && (stopOnError || ["save", "openBill", "reopenDraft", "waitFields"].includes(step.do) || ["repeat_write_blocked", "session_expired"].includes(result.error))) {
      const diag = await inspectPageCompact(page).catch(() => null);
      return { ok: false, failedAt: i, trace, diag, nextAction: result.nextAction || "inspect_failed_step" };
    }
  }
  const lastAction = trace.findLast(entry => entry.nextAction);
  return { ok: trace.every(entry => entry.ok !== false), trace,
    ...(lastAction ? { nextAction: lastAction.nextAction } : {}) };
}
