'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EgoAdapter } = require('../src/ego');

async function loadPrepare() {
  return import('../scripts/ego-page-prepare.mjs');
}

function pageAt(initial, options = {}) {
  const calls = [];
  let current = initial;
  return {
    calls,
    async url() {
      calls.push({ method: 'url', current });
      if (options.urlError) throw options.urlError;
      return current;
    },
    async goto(target) {
      calls.push({ method: 'goto', target });
      if (options.error) throw options.error;
      current = options.next ?? target;
    },
  };
}

test('a blank first page is navigated to the approved target and verified by origin', async () => {
  const { preparePage } = await loadPrepare();
  const page = pageAt('about:blank');
  const result = await preparePage(page, 'https://app.test/approved');
  assert.deepEqual(result, { state: 'ready', action: 'navigated', origin: 'https://app.test', previousOrigin: null });
  assert.deepEqual(page.calls, [
    { method: 'url', current: 'about:blank' },
    { method: 'goto', target: 'https://app.test/approved' },
    { method: 'url', current: 'https://app.test/approved' },
  ]);
});

test('real Ego new-tab URLs are replaceable while malformed URLs are not treated as blank', async () => {
  const { preparePage } = await loadPrepare();
  const page = pageAt('chrome://new-tab-page/');
  assert.deepEqual(await preparePage(page, 'https://app.test/approved'),
    { state: 'ready', action: 'navigated', origin: 'https://app.test', previousOrigin: null });
  assert.equal(page.calls.filter(call => call.method === 'goto').length, 1);

  for (const value of ['', 'not a url', 42, null]) {
    const calls = [];
    const invalid = {
      async url() { return value; },
      async goto(target) { calls.push(target); },
    };
    await assert.rejects(preparePage(invalid, 'https://app.test/approved'), error => {
      assert.equal(error.code, 'EGO_PAGE_PREPARATION_FAILED');
      assert.deepEqual(error.pagePreparation, { state: 'failed', reason: 'url_invalid',
        origin: 'https://app.test', valueType: typeof value });
      return true;
    });
    assert.deepEqual(calls, []);
  }

  const dataPage = pageAt('data:text/html,<title>probe</title>ok');
  assert.deepEqual(await preparePage(dataPage, 'https://app.test/approved'),
    { state: 'ready', action: 'navigated', origin: 'https://app.test', previousOrigin: null });

  await assert.rejects(preparePage(pageAt('about:blank', { next: 'not a url' }), 'https://app.test/approved'), error => {
    assert.deepEqual(error.pagePreparation, { state: 'failed', reason: 'url_invalid', action: 'navigated',
      origin: 'https://app.test', previousOrigin: null, valueType: 'string' });
    return true;
  });
});

test('page URL read failures are preserved without navigation', async () => {
  const { preparePage } = await loadPrepare();
  const unavailable = Object.assign(new Error('Page unresponsive'), { code: 'EGO_PAGE_UNRESPONSIVE' });
  const page = pageAt('', { urlError: unavailable });
  await assert.rejects(preparePage(page, 'https://app.test/approved'), error => {
    assert.deepEqual(error.pagePreparation, { state: 'failed', reason: 'url_unavailable',
      origin: 'https://app.test', errorCode: 'EGO_PAGE_UNRESPONSIVE' });
    return true;
  });
  assert.deepEqual(page.calls.map(call => call.method), ['url']);
});

test('an existing page on the approved origin is kept without navigation', async () => {
  const { preparePage } = await loadPrepare();
  const page = pageAt('https://app.test/workbench?tab=1');
  const result = await preparePage(page, 'https://app.test/approved');
  assert.deepEqual(result, { state: 'ready', action: 'kept', origin: 'https://app.test', previousOrigin: 'https://app.test' });
  assert.deepEqual(page.calls, [{ method: 'url', current: 'https://app.test/workbench?tab=1' }]);
});

test('a page on another origin is navigated to the approved target', async () => {
  const { preparePage } = await loadPrepare();
  const page = pageAt('https://other.test/');
  const result = await preparePage(page, 'https://app.test/approved');
  assert.deepEqual(result, { state: 'ready', action: 'navigated', origin: 'https://app.test', previousOrigin: 'https://other.test' });
  assert.equal(page.calls.filter(call => call.method === 'goto').length, 1);
});

test('navigation failures and post-navigation origin mismatches stop before a business read', async () => {
  const { preparePage } = await loadPrepare();
  await assert.rejects(preparePage(pageAt('about:blank', {
    error: Object.assign(new Error('navigation failed'), { code: 'EGO_NAV' }),
  }), 'https://app.test/approved'), error => {
    assert.equal(error.code, 'EGO_PAGE_PREPARATION_FAILED');
    assert.deepEqual(error.pagePreparation, { state: 'failed', reason: 'navigation_failed', action: 'navigated',
      origin: 'https://app.test', previousOrigin: null, errorCode: 'EGO_NAV' });
    return true;
  });
  await assert.rejects(preparePage(pageAt('about:blank', { next: 'https://login.test/' }),
    'https://app.test/approved'), error => {
    assert.equal(error.code, 'EGO_PAGE_PREPARATION_FAILED');
    assert.deepEqual(error.pagePreparation, { state: 'failed', reason: 'origin_mismatch', action: 'navigated',
      origin: 'https://app.test', previousOrigin: null, actualOrigin: 'https://login.test' });
    return true;
  });
});

test('invalid targets are rejected before touching the page', async () => {
  const { preparePage } = await loadPrepare();
  for (const target of ['about:blank', 'file:///tmp/app', 'not a url']) {
    const page = pageAt('about:blank');
    await assert.rejects(preparePage(page, target), error => error.code === 'EGO_PAGE_PREPARATION_FAILED' &&
      error.pagePreparation.reason === 'invalid_target');
    assert.deepEqual(page.calls, []);
  }
});

test('the ego round config carries the approved page and prepares it before memo installation', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-prepare-round-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const directory = path.join(dataDir, 'execution-1');
  const adapter = new EgoAdapter({ command: path.join(dataDir, 'missing-ego-browser.exe') });
  const result = await adapter.run({ runId: 'run-1', executionId: 'execution-1', name: 'browser-ai:test',
    preparePage: { url: 'https://app.test/approved', origin: 'https://app.test' },
    code: 'return { ok: true };', directory });
  assert.equal(result.executionStarted, false);
  const source = fs.readFileSync(path.join(directory, 'round.mjs'), 'utf8');
  assert.match(source, /"preparePage":\{"url":"https:\/\/app\.test\/approved","origin":"https:\/\/app\.test"\}/);
  assert.ok(source.indexOf('preparePage(page, config.preparePage.url)') < source.indexOf('await memoModule.install'));
});

test('only collapsed minimized targets use temporary desktop metrics', { skip: process.platform !== 'win32' }, async () => {
  const { withDesktopViewport } = await loadPrepare();
  const bounds = { windowState: 'minimized', width: 1240, height: 800 };
  let width = 180, height = 97;
  const changes = [];
  const page = { targetId: 'isolated', async cdp(method, args) {
    if (method === 'Browser.getWindowForTarget') {
      assert.equal(args.targetId, 'isolated');
      return { bounds };
    }
    if (method === 'Page.getLayoutMetrics') return { cssLayoutViewport: { clientWidth: width, clientHeight: height } };
    changes.push(method);
    if (args) ({ width, height } = args);
  } };
  await assert.rejects(withDesktopViewport(page, async () => {
    assert.deepEqual([width, height], [1240, 800]);
    throw new Error('script failed');
  }, assert.fail), /script failed/);
  await withDesktopViewport(page, async () => 1, assert.fail);
  bounds.windowState = 'normal';
  width = 180;
  height = 97;
  await withDesktopViewport(page, async () => 2, assert.fail);
  assert.deepEqual(changes, ['Emulation.setDeviceMetricsOverride', 'Emulation.clearDeviceMetricsOverride']);
});
