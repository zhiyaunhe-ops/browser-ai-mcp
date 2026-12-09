"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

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
    "inspectFormCompact",
    "inspectPageCompact",
    "installNetHook",
    "markNet",
    "openExpenseMenuAndNew",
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
      if (src.includes("draft_modal")) {
        if (modalOpen) return { kind: "draft_modal", fid: "znbzbx_expensebill|draftName", defaultVal: "Default" };
        return null;
      }
      if (src.includes("saveReq")) {
        if (!saved) return null;
        return {
          saveReq: [{ url: "/yonbip-fi-expsrbsm/billtempdata/save", status: 200, traceId: "trace-demo" }],
          toasts: ["Saved successfully"],
          formErrors: [],
        };
      }
      if (src.includes("spin-spinning")) return true;
      if (src.includes("window.__egoKitNet || []")) {
        return [{ url: "/yonbip-fi-expsrbsm/billtempdata/save", status: 200, traceId: "trace-demo" }];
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
