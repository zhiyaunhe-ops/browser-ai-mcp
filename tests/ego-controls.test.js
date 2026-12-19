const test = require('node:test');
const assert = require('node:assert/strict');

test('fill checks the exact value and never replays an unconfirmed action', async () => {
  const { bindControls } = await import('../scripts/ego-controls.mjs');
  const writes = [];
  const page = {
    evaluate: async (_, arg) => arg.expected === undefined || arg.expected === '0012' ? { visible: true } : null,
    fill: async (selector, text) => writes.push([selector, text])
  };
  const { ui } = bindControls(page);
  await ui.fill('#code', '0012');
  await assert.rejects(ui.fill('#other', 'stale', {timeoutMs: 10}), /step 2 #other: value not confirmed/);
  assert.deepEqual(writes, [['#code','0012'], ['#other','stale']]);
});

test('page and step counters are isolated; ambiguous matches never click', async () => {
  const { bindControls } = await import('../scripts/ego-controls.mjs');
  const a = bindControls({ evaluate: async () => ({ ambiguous: true }) });
  const b = bindControls({ evaluate: async () => ({ visible: false }) });
  await assert.rejects(a.ui.click('.dup'), /step 1 .dup: ambiguous/);
  assert.deepEqual(await b.ui.waitFor('.dialog', {hidden:true}), {visible:false});
  assert.equal(typeof b.bip.runSteps, 'function');
  assert.equal(typeof b.bip.openBill, 'function');
});

test('web steps edit and commit a uniquely visible same-origin frame; stop at a duplicate before clicking', async () => {
  const { bindControls } = await import('../scripts/ego-controls.mjs');
  const vm = require('node:vm');
  const url = 'https://example.test/app';
  const events = [];
  const doc = { body: {}, readyState: 'complete', location: new URL(url),
    defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) } };
  const element = { ownerDocument: doc, getBoundingClientRect: () => ({ width: 30, height: 20, left: 0, top: 0 }),
    contains: n => n === element, scrollIntoView() {}, closest: () => null, matches: selector => selector.split(',').includes('input'),
    value: 'old', focus: () => { doc.activeElement = element; }, select: () => events.push('select') };
  const visible = { ...element, contentDocument: doc };
  const hidden = { ...visible, getBoundingClientRect: () => ({ width: 0, height: 0 }) };
  doc.elementFromPoint = () => element;
  doc.querySelectorAll = selector => selector === 'input' ? [element] : [element, element];
  const document = { querySelectorAll: () => [hidden, visible] };
  const page = { url: () => url, keyboard: {
    insertText(text) { events.push(text); element.value = text; },
    press(key) { events.push(key); if (key === 'Backspace') element.value = ''; }
  }, evaluate(fn, input) {
    return vm.runInNewContext('(' + fn + ')(input)', { document, location: new URL(url), input });
  }};
  const { ui } = bindControls(page);
  const result = await ui.runSteps({ runUrl: url, frames: ['#main'], steps: [
    { do: 'fill', selector: 'input', value: 'A' }, { do: 'waitFor', selector: 'input', value: 'A' },
    { do: 'fill', selector: 'input', value: '' }, { do: 'click', selector: 'button' },
    { do: 'fill', selector: 'input', value: 'never' }
  ] });
  assert.equal(result.failedAt, 3, result.error);
  assert.match(result.error, /ambiguous/);
  assert.equal(result.trace[1].value, 'A');
  assert.deepEqual(events, ['select', 'A', 'Tab', 'select', 'Backspace', 'Tab']);
  const moved = await ui.runSteps({ runUrl: 'https://another.test', steps: [{ do: 'click', selector: 'button' }] });
  assert.match(moved.error, /origin/);
});

test('a framed click sends one real pointer event through the frame border and respects parent overlays', async () => {
  const { bindControls } = await import('../scripts/ego-controls.mjs');
  const vm = require('node:vm');
  const location = new URL('https://example.test/');
  const view = { getComputedStyle: () => ({ visibility: 'visible' }) };
  let overlay = true;
  const document = { defaultView: view, querySelectorAll: () => [frame],
    elementFromPoint: (x, y) => overlay || x !== 74 || y !== 44 ? null : frame };
  const doc = { defaultView: view, body: {}, location, readyState: 'complete', querySelectorAll: () => [el],
    elementFromPoint: () => el };
  const frame = { ownerDocument: document, contentDocument: doc, clientLeft: 2, clientTop: 2,
    offsetWidth: 200, offsetHeight: 100, getBoundingClientRect: () => ({ left: 10, top: 20, width: 400, height: 200 }) };
  const el = { ownerDocument: doc, innerText: 'Select', scrollIntoView() {}, closest: () => null, matches: () => false,
    contains: n => n === el, getBoundingClientRect: () => ({ left: 20, top: 5, width: 20, height: 10 }) };
  const clicks = [];
  const { ui } = bindControls({ url: () => location.href, mouse: { click: (x, y) => clicks.push([x, y]) },
    evaluate: (fn, input) => vm.runInNewContext('(' + fn + ')(input)', { document, location, input }) });
  const command = { runUrl: location.href, frames: ['iframe'],
    steps: [{ do: 'click', selector: 'button', text: 'Select', timeoutMs: 5 }] };
  assert.equal((await ui.runSteps(command)).ok, false);
  assert.equal(clicks.length, 0);
  overlay = false;
  assert.equal((await ui.runSteps(command)).ok, true);
  assert.deepEqual(clicks, [[74, 44]]);
});
