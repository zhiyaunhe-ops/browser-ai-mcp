'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { inspectProgram, assertProgram, validateCall, assertCall } = require('../src/program-contract');

function issueCodes(code) {
  return inspectProgram(code).issues.map(issue => issue.code);
}

test('program inspection accepts browser globals only inside page.evaluate callbacks', () => {
  assert.deepEqual(issueCodes('const n = await page.evaluate(() => document.querySelectorAll("input").length);'), []);
  assert.deepEqual(issueCodes('const read = () => document.title; await page.evaluate(read);'), []);
  assert.deepEqual(issueCodes('const read = function () { return location.href; }; await page.evaluate(read);'), []);
  assert.deepEqual(issueCodes('await page.evaluate(function read() { return window.location.href; });'), []);
});

test('program inspection reports free browser globals in Node scope but allows lexical bindings', () => {
  assert.ok(issueCodes('const n = document.querySelectorAll("input").length;').includes('EGO_NODE_CONTEXT'));
  assert.ok(issueCodes('const href = location.href;').includes('EGO_NODE_CONTEXT'));
  assert.ok(issueCodes('const title = window.document.title;').includes('EGO_NODE_CONTEXT'));
  assert.deepEqual(issueCodes('const document = { title: "node value" }; console.log(document.title);'), []);
  assert.deepEqual(issueCodes('function read(document) { return document.title; }'), []);
  assert.deepEqual(issueCodes('if (true) { const location = "local"; console.log(location); }'), []);
  assert.deepEqual(issueCodes('class page { locator() {} } new page().locator();'), []);
  assert.deepEqual(issueCodes('class DocumentValue { read(document) { return document.title; } }'), []);
  assert.deepEqual(issueCodes('if (typeof document !== "undefined") console.log("optional");'), []);
});

test('program inspection warns when an unmarked function closes over browser globals', () => {
  const result = inspectProgram('function readLater() { return document.title; }');
  assert.deepEqual(result.issues, []);
  assert.ok(result.warnings.some(warning => warning.code === 'EGO_CONTEXT_UNCERTAIN'));
});

test('observed outer sel capture is diagnosed and passing it as an argument works across realms', async () => {
  // Reproduce the two-round shape of the recorded failure without opening a
  // browser or replaying its preceding UI action.
  const code = `const sel = await page.evaluate(() => true);
const out = await page.evaluate(() => {
  const txt = 'Browser fixture';
  return sel ? txt.slice(0, 900) : txt.slice(0, 400);
});
return { sel, out };`;
  const browser = vm.createContext({});
  const page = { evaluate(callback, argument) {
    browser.__input = argument;
    return vm.runInContext(`(${callback.toString()})(__input)`, browser);
  } };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  await assert.rejects(new AsyncFunction('page', code)(page), error =>
    error.name === 'ReferenceError' && /sel is not defined/.test(error.message));
  const result = assertProgram(code);
  assert.deepEqual(result.issues, []);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].code, 'EGO_PAGE_CLOSURE');
  assert.equal(result.warnings[0].line, 4);
  assert.match(result.warnings[0].message, /sel.*second argument/);

  const corrected = code.replace('page.evaluate(() => {', 'page.evaluate((sel) => {')
    .replace('\n});\nreturn', '\n}, sel);\nreturn');
  assert.deepEqual(inspectProgram(corrected), { issues: [], warnings: [] });
  assert.deepEqual(await new AsyncFunction('page', corrected)(page), { sel: true, out: 'Browser fixture' });
});

test('capture warnings follow outer bindings through named callbacks, aliases and nested functions', () => {
  for (const code of [
    'const sel = true; await page.evaluate(() => sel);',
    'let sel = true; const read = () => sel; const alias = read; await page.evaluate(alias);',
    'const sel = true; function read() { return sel; } await page.evaluate(read);',
    'async function run(sel) { return page.evaluate(() => sel); }',
    'for (const sel of [true]) { await page.evaluate(() => sel); }',
    'const sel = true; await page.evaluate(() => { const nested = () => sel; return nested(); });',
    'const sel = true; await page.evaluate(() => { { const sel = false; } return sel; });',
    'const sel = true; await page.evaluate(() => ({ sel }));',
    'const sel = "key"; await page.evaluate(() => ({ [sel]: true }));'
  ]) {
    const result = inspectProgram(code);
    assert.deepEqual(result.issues, [], code);
    assert.equal(result.warnings.length, 1, code);
    assert.equal(result.warnings[0].code, 'EGO_PAGE_CLOSURE', code);
    assert.match(result.warnings[0].message, /^sel is declared outside/, code);
  }
  const result = inspectProgram('const sel = true; await page.evaluate(() => [sel, sel, sel]);');
  assert.equal(result.warnings.length, 1, 'one actionable warning per name and callback');
});

test('callback parameters and local bindings remain available to nested browser functions', () => {
  for (const code of [
    'const sel = true; await page.evaluate(sel => sel, sel);',
    'const sel = true; await page.evaluate(({ sel }) => { const inner = () => sel; return inner(); }, { sel });',
    'const sel = true; await page.evaluate(() => { const sel = false; return () => sel; });',
    'const sel = true; await page.evaluate(() => { var sel = false; return sel; });',
    'const sel = true; await page.evaluate(() => { try { throw false; } catch (sel) { return sel; } });',
    'const sel = true; await page.evaluate(() => { for (const sel of [false]) return sel; });',
    'const sel = true; await page.evaluate(() => { function inner(sel) { return sel; } return inner(false); });',
    'const sel = true; await page.evaluate(() => { class sel { read() { return sel; } } return new sel(); });',
    'function read() { return read; } await page.evaluate(read);',
    'await page.evaluate(function read() { return read; });'
  ]) assert.deepEqual(inspectProgram(code), { issues: [], warnings: [] }, code);
});

test('page globals, property names and optional global probes are not reported as captures', () => {
  for (const code of [
    'await page.evaluate(() => [document.title, navigator.language, customPageGlobal]);',
    'const document = {}; const JSON = {}; const URL = {}; await page.evaluate(() => [document.title, JSON.stringify(1), new URL(location.href).host]);',
    'const sel = true; await page.evaluate(() => ({ sel: globalThis.sel }));',
    'const sel = true; await page.evaluate(() => ({ sel() { return document.title; } }));',
    'const sel = true; await page.evaluate(() => typeof sel);',
    'const sel = true; const page = { evaluate(fn) { return fn(); } }; page.evaluate(() => sel);'
  ]) assert.deepEqual(inspectProgram(code), { issues: [], warnings: [] }, code);
});

test('possible outer captures stay warnings because a page can independently define the same global', async () => {
  const code = 'const sel = false; return await page.evaluate(() => sel);';
  const result = assertProgram(code);
  assert.equal(result.warnings[0].code, 'EGO_PAGE_CLOSURE');
  const browser = vm.createContext({ sel: true });
  const page = { evaluate: callback => vm.runInContext(`(${callback.toString()})()`, browser) };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  assert.equal(await new AsyncFunction('page', code)(page), true);
});

test('a round uses its assigned task instead of creating an untracked space', () => {
  assert.throws(() => assertProgram('await globalThis.createTaskSpace("extra")'), /supplied task/);
  assert.throws(() => assertProgram('await taskSpace("extra")'), /supplied task/);
  assert.doesNotThrow(() => assertProgram('await task.newPage()'));
});

test('assertProgram exposes a stable contract error with located issues', () => {
  assert.throws(() => assertProgram('document.title'), error => {
    assert.equal(error.code, 'EGO_PROGRAM_CONTRACT');
    assert.ok(error.issues.some(issue => issue.line === 1 && Number.isInteger(issue.column)));
    return true;
  });
});

test('documented calls remain valid and observed unsupported forms are rejected', () => {
  assert.deepEqual(validateCall('page.fill', ['#email', 'a@b.test', { clearFirst: true, timeout: 1000 }]), []);
  assert.deepEqual(validateCall('page.goto', ['https://example.test', { timeout: 1000, waitUntil: 'domcontentloaded' }]), []);
  assert.deepEqual(validateCall('page.screenshot', [{ path: 'C:\\temp\\capture.png' }]), []);
  assert.deepEqual(validateCall('page.mouse.wheel', [0, 600, { label: 'scroll' }]), []);
  assert.deepEqual(validateCall('page.mouse.down', [{ button: 'left' }]), []);

  assert.ok(validateCall('page.fill', ['#email', 'a@b.test', { label: 'email' }]).length);
  assert.ok(validateCall('page.goto', ['https://example.test', { timeoutMs: 1000 }]).length);
  assert.ok(validateCall('page.screenshot', [{ label: 'capture' }]).length);
  assert.ok(validateCall('page.screenshot', [{ path: 'capture.png' }]).length);
  assert.ok(validateCall('page.mouse.wheel', [0]).length);
  assert.ok(validateCall('page.mouse.wheel', [0, Number.NaN]).length);
  assert.ok(validateCall('page.mouse.down', ['left']).length);
});

test('unsupported method checks ignore shadowed Page names and computed dynamic calls', () => {
  assert.deepEqual(issueCodes('const page = { locator() {} }; page.locator();'), []);
  assert.deepEqual(issueCodes('page[method]();'), []);
  assert.ok(issueCodes('page.locator("input");').includes('EGO_UNSUPPORTED_API'));
  assert.ok(issueCodes('page["frames"]();').includes('EGO_UNSUPPORTED_API'));
});

test('assertCall exposes actionable API contract details', () => {
  assert.throws(() => assertCall('page.fill', ['#email', 'a@b.test', { label: 'email' }]), error => {
    assert.equal(error.code, 'EGO_API_CONTRACT');
    assert.match(error.message, /does not accept label/);
    return true;
  });
});

test('embedded static imports and exports are rejected while dynamic imports remain valid', () => {
  assert.ok(issueCodes('import value from "./module.js";').includes('EGO_PROGRAM_SYNTAX'));
  assert.ok(issueCodes('export const value = 1;').includes('EGO_PROGRAM_SYNTAX'));
  assert.deepEqual(issueCodes('await import("./module.js");'), []);
});

test('background scripts leave desktop windows alone but may focus form controls', () => {
  for (const code of [
    'await page.evaluate(() => { window.moveTo(60,40); window.resizeTo(1440,852); })',
    'await page.evaluate(() => window.focus())',
    'await page.cdp("Page.bringToFront")',
    'await page.cdp("Browser.setWindowBounds", {})'
  ]) assert.throws(() => assertProgram(code), e => !e.executionStarted && e.issues[0].code === 'EGO_WINDOW_ACTION');
  assertProgram('await page.evaluate(() => document.querySelector("input").focus())');
});

test('old frame stalls do not disable background capture', () => {
  const error = { code: 'EGO_PAGE_UNRESPONSIVE', message: 'Page.captureScreenshot timed out' };
  const previous = [0, 100000].map(finishedAt => ({ finishedAt, pageLabel: 'p1', error }));
  const options = { previous, pageLabel: 'p1', now: 120000 };
  const shot = 'await page.screenshot()';
  assertProgram(shot, options);
  assertProgram('await page.snapshot()', options);
  assertProgram(shot, { ...options, pageLabel: 'p2' });
  assertProgram(shot, { ...options, now: 180000 });
});
