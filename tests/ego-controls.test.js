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
