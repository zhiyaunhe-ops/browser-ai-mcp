"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");

const KIT_URL = pathToFileURL(path.resolve(__dirname, "..", "scripts", "yonbip-ego-kit.mjs")).href;

async function loadKit() {
  return import(KIT_URL);
}

test("yonbip-ego-kit exports all expected v1.3 primitives", async () => {
  const kit = await loadKit();
  const expected = [
    "DEFAULT_SITE_ALLOW_CATEGORIES",
    "checkSession",
    "clearDialogs",
    "clickVisible",
    "ensureSpace",
    "fillGridCell",
    "getDialogState",
    "grantSitePermissions",
    "handleDialog",
    "inspectEmployee",
    "inspectFormCompact",
    "inspectPageCompact",
    "installNetHook",
    "markNet",
    "openBill",
    "openExpenseMenuAndNew",
    "openMenu",
    "openService",
    "pickRefer",
    "readNet",
    "reopenDraft",
    "runSteps",
    "safeClose",
    "safeGoto",
    "safeReload",
    "saveAndReadback",
    "setHeaderField",
    "suppressBeforeUnload",
    "waitForCondition",
    "waitIdle",
  ];
  assert.deepEqual(Object.keys(kit).sort(), expected);
});

test("saveAndReadback strictly refuses submit mode", async () => {
  const kit = await loadKit();
  const fakePage = { evaluate: async () => ({}) };
  await assert.rejects(
    () => kit.saveAndReadback(fakePage, { mode: "submit" }),
    /Unsupported save mode/
  );
});

// Exercise the serialized reader with different workbench and child-frame VMs.
function mdfPage() {
  const style = () => ({ visibility: "visible", opacity: "1" });
  const top = { defaultView: { getComputedStyle: style }, URL: "https://example.org/" };
  const child = { defaultView: { getComputedStyle: style }, URL: "https://example.org/list?serviceCode=app" };
  const node = (doc, tagName, fieldid, innerText) => ({
    ownerDocument: doc, tagName, innerText, getAttribute: () => fieldid, querySelector: () => null,
    getBoundingClientRect: () => ({ width: 10, height: 10 }), matches: () => tagName === "A",
  });
  const tab = { ...node(top, "LI"), id: "app-nav" };
  const host = { ...node(top, "IFRAME"), contentDocument: child };
  top.getElementById = id => id === "app" && host;
  top.querySelectorAll = selector => selector === "iframe" ? [{}, host] : [tab];
  const state = { clicks: 0, code: "000123", display: "000123", service: "app" };
  child.querySelectorAll = () => state.clicks
    ? [node(child, "DIV", "card|code_text", state.display)]
    : [node(child, "A", "list|code|0_alink", "000123")];
  const list = {
    getParams: () => ({ billNo: "list", billType: "VoucherList", diworkCode: state.service }),
    getGridModel: () => ({ getRowsCount: () => 1, getCellValue: () => state.code }),
  };
  const card = {
    getParams: () => ({ billNo: "card", billType: "Voucher", diworkCode: state.service }),
    get: key => ({
      getValue: () => key === "code" ? state.code : "not rendered",
      getState: name => name === "bIsNull" ? false : null,
    }),
  };
  top.defaultView.cb = { utils: { getActiveVm: () => { throw new Error("wrong frame"); } } };
  Object.assign(child.defaultView, { cb: { utils: {} }, yya_list: list, yya_card: card });
  const page = {
    evaluate: async (fn, args) => {
      if (fn.name === "mdfSnapshot") return vm.runInNewContext("(" + fn + ")(args)", { document: top, URL, args });
      if (String(fn).includes("casUrl")) return { ok: true };
      return { modals: [], toasts: [] };
    },
    ys: { click: async (code, options) => {
      assert.equal(code, "000123");
      assert.equal(options.framePath, "0/1");
      state.clicks++;
      return { clicked: true };
    } },
  };
  return { page, state, host, child, list, card };
}

test("openBill verifies frame, rendered link and same-number detail without leaking hidden values", async () => {
  const kit = await loadKit();
  const { page, state } = mdfPage();
  const result = await kit.runSteps(page, [{ do: "openBill", code: "000123", headerFields: ["hidden"] }]);
  assert.equal(result.ok, true);
  const mdf = result.trace[0].mdf;
  assert.equal(mdf.source, "yya_bill");
  assert.equal(mdf.fields.code.value, "000123");
  assert.equal(mdf.fields.code.required, true);
  assert.equal(mdf.fields.hidden.rendered, false);
  assert.equal("value" in mdf.fields.hidden, false);
  assert.equal(state.clicks, 1);
});

test("menu rechecks position after a slide and opens only the requested service", async () => {
  const kit = await loadKit();
  const { page } = mdfPage();
  const evaluate = page.evaluate;
  const clicks = [];
  page.mouse = { click: async (x, y) => clicks.push([x, y]) };
  let probes = 0;
  page.evaluate = async (fn, args) => {
    if (fn.name !== "menuTarget") return evaluate(fn, args);
    if (args.stage === "toggle") return { opened: true };
    return { id: "app", x: probes++ ? 70 : 20, y: 50, label: "Case" };
  };
  const result = await kit.openMenu(page, { menu: "Case", billCode: "000123" });
  assert.equal(result.ok, true);
  assert.deepEqual(clicks, [[70, 50]]);
  assert.equal(result.service, "app");
});

test("employee inspection reads the live leaf without a click, then opens only a verified workbench", async () => {
  const kit = await loadKit();
  const { page, state } = mdfPage();
  const original = page.evaluate;
  const clicks = [];
  const ctx = { userid: "u", username: "Robin", tenantid: "t", ext: { admin: false } };
  const input = { menu: "Expense", serviceCode: "app", employee: {
    userId: "u", tenantId: "t", name: "Robin", department: "Finance", title: "Example Company"
  } };
  const department = { innerText: "Finance" };
  const leaf = { textContent: "Expense", offsetWidth: 50, scrollIntoView() {}, contains: () => true,
    getBoundingClientRect: () => ({ x: 1, y: 2, width: 20, height: 20 }), closest: () => ({ id: "recent-app" }) };
  const sidebar = { offsetWidth: 100, getBoundingClientRect: () => ({ x: 0 }), querySelectorAll: () => [leaf] };
  const document = { title: "EXAMPLE Company Ltd.", elementFromPoint: () => leaf,
    querySelector: selector => selector.includes("sideBar") ? sidebar : department };
  const window = { diworkContext: async () => ctx };
  page.mouse = { click: async (...args) => clicks.push(args) };
  page.evaluate = (fn, args) => fn.name === "menuTarget"
    ? vm.runInNewContext("(" + fn + ")(args)", { window, document, args })
    : original(fn, args);
  const inspection = await kit.inspectEmployee(page, input);
  assert.equal(inspection.workbench.serviceCode, "app");
  assert.equal(inspection.workbench.department, "Finance");
  assert.equal(inspection.workbench.userId, undefined);
  for (const [change, error] of [
    [{ name: "Pat" }, "employee_name_mismatch"],
    [{ department: "Sales" }, "employee_department_mismatch"],
    [{ title: "Example Comp" }, "workbench_title_mismatch"],
    [{ userId: "other" }, "employee_identity_mismatch"],
    [{ tenantId: "other" }, "employee_identity_mismatch"]
  ]) {
    const result = await kit.openMenu(page, { ...input, employee: { ...input.employee, ...change } });
    assert.equal(result.error, error);
  }
  ctx.ext.admin = true;
  assert.equal((await kit.openMenu(page, input)).error, "employee_not_confirmed");
  assert.equal(clicks.length, 0);
  ctx.ext.admin = false;
  const result = await kit.openMenu(page, { ...input, billCode: "000123" });
  assert.equal(result.ok, true);
  assert.equal(result.workbench.menu, "Expense");
  assert.equal(result.workbench.admin, false);
  assert.equal(clicks.length, 1);
  assert.equal(state.clicks, 1);
});

test("metadata inferred from the goal does not export a field value", async () => {
  const kit = await loadKit();
  const { page, child } = mdfPage();
  const query = child.querySelectorAll;
  child.querySelectorAll = () => {
    const nodes = query();
    if (nodes[0].tagName === "A") return nodes;
    const label = { ...nodes[0], getAttribute: () => "card|doc__ORG_A_tips", innerText: "Company" };
    return [...nodes, label, { ...label, getAttribute: () => "card|doc__ORG_A_text", innerText: "Private" }];
  };
  const result = await kit.openBill(page, "000123", { stateKeys: ["doc__ORG_A"] });
  const field = result.mdf.fields.doc__ORG_A;
  assert.equal(field.pageLabel, "Company");
  assert.equal(field.rendered, true);
  assert.equal(field.stateOnly, true);
  assert.equal("value" in field || "display" in field, false);
});

test("label lookup scans beyond the preview, avoids nearby labels and never chooses between duplicates", async () => {
  const kit = await loadKit();
  const { page, child, state } = mdfPage();
  const original = child.querySelectorAll;
  child.querySelectorAll = () => {
    const nodes = original();
    if (!state.clicks) return nodes;
    const add = (id, innerText) => nodes.push({ ...nodes[0], getAttribute: () => id, innerText });
    for (let i = 0; i < 37; i++) add("card|f" + i + "_tips", "Label " + i);
    add("card|iso_tips", "Payment\n  Currency");
    add("card|iso_text", "USD");
    add("card|a_tips", "Rate");
    add("card|b_tips", "Rate");
    add("card|a_text", "1.0");
    add("other|code_tips", "Currency");
    add("card|grid|col_tips", "Currency");
    add("card|locked_tips", "Account");
    add("card|owner_tips", "Owner:");
    add("card|owner_text", "unrequested person");
    const hidden = { ...nodes[0], getBoundingClientRect: () => ({ width: 0, height: 0 }) };
    nodes.push({ ...hidden, getAttribute: () => "card|secret_tips", textContent: "Contact" });
    nodes.push({ ...hidden, getAttribute: () => "card|secret_text", textContent: "private number" });
    nodes.push({ ...hidden, getAttribute: () => "card|other_tips", textContent: "Payment Currency" });
    return nodes;
  };
  const headerLabels = ["Payment Currency", "Currency", "Rate", "Account", "Contact", "Owner"];
  const { mdf } = await kit.openBill(page, "000123", { headerLabels, headerFields: ["code"] });
  assert.equal(mdf.visibleLabelCount, 42);
  assert.equal(mdf.labelMatches.Owner.status, "not_visible");
  assert.equal(mdf.labelMatches.Owner.variants[0].label, "Owner:");
  assert.equal(mdf.labelMatches.Owner.variants[0].visibleCount, 1);
  assert.equal(mdf.fields.owner, undefined);
  assert.equal(mdf.moreLabels, true);
  assert.equal(mdf.fieldLabels.iso, undefined);
  assert.equal(mdf.labelMatches.Contact.status, "hidden");
  assert.equal(mdf.labelMatches.Contact.visibleCount, 0);
  assert.equal(mdf.labelMatches.Contact.hiddenCount, 1);
  assert.equal(mdf.fields.secret, undefined);
  assert.ok(!JSON.stringify(mdf).includes("private number"));
  assert.equal(mdf.labelMatches["Payment Currency"].key, "iso");
  assert.equal(mdf.labelMatches["Payment Currency"].status, "matched");
  assert.equal(mdf.labelMatches["Payment Currency"].visibleCount, 1);
  assert.equal(mdf.labelMatches["Payment Currency"].hiddenCount, 1);
  assert.equal(mdf.fields.iso.display, "USD");
  assert.equal("value" in mdf.fields.iso, false);
  assert.equal(mdf.labelMatches.Currency.status, "not_visible");
  assert.equal(mdf.labelMatches.Rate.status, "ambiguous");
  assert.equal(mdf.labelMatches.Rate.visibleCount, 2);
  assert.deepEqual([...mdf.labelMatches.Rate.keys], ["a", "b"]);
  assert.equal(mdf.fields.a, undefined);
  assert.equal(mdf.labelMatches.Account.status, "unreadable");
  const current = await kit.inspectFormCompact(page, { headerLabels });
  assert.equal(current.mdf.fields.iso.display, "USD");
  assert.equal(state.clicks, 1);
  child.querySelectorAll = original;
  const empty = await kit.inspectFormCompact(page, { headerLabels });
  assert.equal(empty.mdf.labelMatches.Currency.status, "unavailable");
});

test("reader rejects stale services and recycled grid rows; unsupported frame keeps DOM inspection", async () => {
  const kit = await loadKit();
  const { page, child, list, host, state } = mdfPage();
  child.defaultView.cb.utils.getVmByServiceCode = service => service === "app" && list;
  const snapshot = async () => (await kit.inspectPageCompact(page)).mdf;
  assert.equal((await snapshot()).source, "getVmByServiceCode");
  state.service = "background-tab";
  assert.equal((await kit.openBill(page, "000123")).error, "model_mismatch");
  state.service = "app";
  state.code = "000124";
  assert.equal((await snapshot()).links.length, 0);
  host.contentDocument = null;
  assert.equal((await snapshot()).reason, "inaccessible_frame");
  assert.equal(state.clicks, 0);
});

test("wrong detail stops even a best-effort batch and does not replay the click", async () => {
  const kit = await loadKit();
  const { page, state } = mdfPage();
  state.display = "000999";
  const result = await kit.runSteps(page, [
    { do: "openBill", code: "000123", timeout: 160 }, { do: "inspect" }
  ], { stopOnError: false });
  assert.equal(result.trace[0].error, "detail_not_confirmed");
  assert.equal(result.trace.length, 1);
  assert.equal(state.clicks, 1);
});

test("ensureSpace reuses agent-owned space, claims user space, and takes over delegated space", async () => {
  const kit = await loadKit();
  const prev = {
    listTaskSpaces: globalThis.listTaskSpaces,
    taskSpace: globalThis.taskSpace,
    claimTaskSpace: globalThis.claimTaskSpace,
    takeOverTaskSpace: globalThis.takeOverTaskSpace,
  };

  const calls = [];
  const makeTask = (id) => ({
    spaceId: id,
    pages: async () => [{ label: "p1", url: async () => "https://example.test/", title: async () => "Home" }],
    tabs: async () => [{ label: "p1", title: "Home", url: "https://example.test/", active: true, openedBy: "agent" }],
  });

  try {
    globalThis.listTaskSpaces = async () => [
      { id: 1, name: "agent-space", ownership: "agent" },
      { id: 2, name: "user-space", profileId: "Profile 2", ownership: "user" },
      { id: 3, name: "delegated-space", ownership: "agentDelegatedToUser" },
    ];
    globalThis.taskSpace = async (arg, opts) => {
      calls.push(["taskSpace", arg, opts || null]);
      return makeTask(typeof arg === "number" ? arg : 99);
    };
    globalThis.claimTaskSpace = async (id) => {
      calls.push(["claimTaskSpace", id]);
      return makeTask(id);
    };
    globalThis.takeOverTaskSpace = async (id) => {
      calls.push(["takeOverTaskSpace", id]);
      return makeTask(id);
    };

    const r1 = await kit.ensureSpace("agent-space");
    assert.equal(r1.spaceId, 1);
    await assert.rejects(kit.ensureSpace("user-space", { profileId: "Profile 4" }), /not requested Profile 4/);
    const r2 = await kit.ensureSpace("user-space", { profileId: "Profile 2" });
    assert.equal(r2.spaceId, 2);
    const r3 = await kit.ensureSpace("delegated-space");
    assert.equal(r3.spaceId, 3);
    const r4 = await kit.ensureSpace("brand-new", { profileId: "Profile 2" });
    assert.equal(r4.spaceId, 99);

    assert.deepEqual(calls, [
      ["taskSpace", 1, null],
      ["claimTaskSpace", 2],
      ["takeOverTaskSpace", 3],
      ["taskSpace", "brand-new", { profileId: "Profile 2" }],
    ]);
  } finally {
    Object.assign(globalThis, prev);
  }
});

test("saveAndReadback handles Draft Name confirmation modal and captures billtempdata/save", async () => {
  const kit = await loadKit();
  const actions = [];
  let modalOpen = false;
  let saved = false;

  const fakePage = {
    mouse: {
      click: async (x, y, opts) => {
        actions.push(["click", opts?.label || `${x},${y}`]);
        if (opts?.label === "Save as Draft") modalOpen = true;
        if (opts?.label === "confirm draft name") {
          modalOpen = false;
          saved = true;
        }
      },
    },
    fill: async (sel, val) => {
      actions.push(["fill", sel, val]);
    },
    evaluate: async (fn, arg) => {
      const src = String(fn);
      if (src.includes("__egoKitNetHooked")) return { hooked: true, count: 0 };
      if (src.includes("__egoKitNetMark =")) return 0;
      if (src.includes("__egoKitWrites")) return null;
      if (src.includes("draft_modal")) {
        if (modalOpen) return { kind: "draft_modal", fid: "znbzbx_expensebill|draftName", defaultVal: "Default" };
        return null;
      }
      if (src.includes("saveReq")) {
        if (!saved) return null;
        return {
          saveReq: [{ url: "/yonbip-fi-expsrbsm/billtempdata/save", status: 200, code: "200", traceId: "trace-demo" }],
          toasts: ["Saved successfully"],
          formErrors: [],
        };
      }
      if (src.includes("spin-spinning")) return true;
      if (src.includes("window.__egoKitNet || []")) {
        return [{ url: "/yonbip-fi-expsrbsm/billtempdata/save", status: 200, code: "200", traceId: "trace-demo" }];
      }
      if (src.includes('|code"]')) return "DEMO001";
      // clickVisible locator
      if (arg && arg.selector) {
        return { x: 100, y: 200, w: 60, h: 30, tag: "BUTTON", fieldid: null, text: "OK", matchCount: 1 };
      }
      return null;
    },
  };

  const res = await kit.saveAndReadback(fakePage, { mode: "draft", draftName: "Smoke Draft", timeout: 3000 });
  assert.equal(res.ok, true);
  assert.equal(res.draftModalHandled, true);
  assert.equal(res.billCode, "DEMO001");
  assert.equal(res.saveReq[0].traceId, "trace-demo");
  assert.deepEqual(actions, [
    ["click", "Save as Draft"],
    ["fill", 'input[fieldid="znbzbx_expensebill|draftName"]', "Smoke Draft"],
    ["click", "confirm draft name"],
  ]);
});

test("pickRefer scopes search input strictly to input[fieldid=...] and uses page.fill + Enter", async () => {
  const kit = await loadKit();
  const actions = [];
  let modalClosed = false;
  let valueAfter = "Vendor A";

  const fakePage = {
    mouse: {
      click: async (x, y, opts) => {
        actions.push(["click", opts?.label || `${x},${y}`]);
        if (opts?.label === "confirm refer selection") modalClosed = true;
      },
    },
    fill: async (sel, val) => {
      actions.push(["fill", sel, val]);
    },
    keyboard: {
      press: async (key) => {
        actions.push(["press", key]);
      },
    },
    evaluate: async (fn, arg) => {
      const src = String(fn);
      if (src.includes("querySelectorAll(`input[fieldid=")) return true;
      if (src.includes("searchInput: preferred")) {
        return { open: true, inputCount: 1, rowCount: 3, searchInput: { fid: "aa_vendorref|code", ph: "Code", x: 10, y: 20 } };
      }
      if (src.includes("matches: rows.length")) {
        return { x: 200, y: 300, text: "01358 Vendor A", matches: 1 };
      }
      if (src.includes('return button ? "confirm"')) return "confirm";
      if (src.includes("![...document.querySelectorAll")) return modalClosed;
      if (src.includes("spin-spinning")) return true;
      if (arg && arg.selector) {
        return { x: 50, y: 60, w: 40, h: 20, tag: "BUTTON", fieldid: null, text: "OK", matchCount: 1 };
      }
      return modalClosed ? valueAfter : "";
    },
  };

  const res = await kit.pickRefer(fakePage, {
    billNo: "znbzbx_expensebill",
    field: "pk_cusdoc_name",
    query: "01358",
    match: "01358",
    timeout: 3000,
  });
  assert.equal(res.ok, true);
  assert.equal(res.after, "Vendor A");
  assert.equal(res.modalClosed, true);
  assert.ok(actions.some((a) => a[0] === "fill" && a[1] === 'input[fieldid="aa_vendorref|code"]' && a[2] === "01358"));
  assert.ok(actions.some((a) => a[0] === "press" && a[1] === "Enter"));
});

test("waitForCondition returns truthy value from predicate", async () => {
  const kit = await loadKit();
  let tries = 0;
  const fakePage = {
    evaluate: async () => {
      tries += 1;
      return tries >= 2 ? { ready: true } : null;
    },
  };
  const res = await kit.waitForCondition(fakePage, () => true, undefined, { timeout: 2000, interval: 20 });
  assert.deepEqual(res, { ready: true });
  assert.equal(tries, 2);
});

test("openService resolves query via getServiceForPage and invokes handlers.openService", async () => {
  const kit = await loadKit();
  const openedCodes = [];
  const fakePage = {
    url: async () => "https://global.yonyoucloud.com/#/",
    fetch: async () => ({
      status: 200,
      body: JSON.stringify({
        data: { recordList: [{ serviceCode: "znbzbx_busimemo_comrulelist", serviceName: "Expense Item Allocation" }] },
      }),
    }),
    evaluate: async (fn, arg) => {
      const src = String(fn);
      if (src.includes("__egoKitNetHooked")) return { hooked: true, count: 0 };
      if (src.includes("__egoKitNetMark =")) return 0;
      if (src.includes("casUrl")) return { ok: true, url: "https://global.yonyoucloud.com/#/" };
      if (src.includes("window.handlers")) {
        openedCodes.push(arg);
        return { ok: true, method: "handlers.openService" };
      }
      if (src.includes("spin-spinning")) return true;
      if (src.includes("hasBtns")) return { url: "https://global.yonyoucloud.com/#/service/znbzbx_busimemo_comrulelist", code: arg };
      if (src.includes("window.__egoKitNet || []")) return [];
      return null;
    },
  };

  const res = await kit.openService(fakePage, { query: "Allocation", timeout: 3000 });
  assert.equal(res.ok, true);
  assert.equal(res.serviceCode, "znbzbx_busimemo_comrulelist");
  assert.equal(res.method, "handlers.openService");
  assert.deepEqual(openedCodes, ["znbzbx_busimemo_comrulelist"]);
});

test("runSteps executes a batch and stops with compact diag on failure", async () => {
  const kit = await loadKit();
  const fakePage = {
    url: async () => "https://global.yonyoucloud.com/#/",
    evaluate: async (fn) => {
      const src = String(fn);
      if (src.includes("casUrl")) return { ok: true, url: "https://global.yonyoucloud.com/#/" };
      if (src.includes("spin-spinning")) return true;
      if (src.includes("activeTabs")) {
        return { title: "Demo", activeTabs: [], buttons: [{ text: "Save" }], inputs: [], modals: [], rows: [], toasts: [] };
      }
      return null;
    },
  };

  const okRes = await kit.runSteps(fakePage, [{ do: "waitIdle", quietMs: 0 }, { do: "inspect" }]);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.trace.length, 2);
  assert.equal(okRes.trace[1].page.title, "Demo");

  const failRes = await kit.runSteps(fakePage, [{ do: "unknown_op" }, { do: "inspect" }]);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.failedAt, 0);
  assert.equal(failRes.trace.length, 1);
  assert.equal(failRes.diag.title, "Demo");
});
