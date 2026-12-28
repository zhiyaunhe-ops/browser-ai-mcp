'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const MiB = 1024 ** 2;
async function fixture() {
  const { managePages } = await import('../scripts/ego-resources.mjs');
  const { createNetworkCapture } = await import('../scripts/ego-network.mjs');
  const now = Date.now(), calls = [], events = [];
  const tabs = [{ label: 'p1', openedBy: 'agent', active: true }];
  const page = {
    async cdp(method) {
      calls.push(method);
      return { usedSize: (calls.length === 1 ? 96 : 40) * MiB };
    }
  };
  const task = { tabs: async () => tabs, page: label => {
    assert.equal(label, 'p1');
    return page;
  }};
  const network = createNetworkCapture('check');
  network.track(page, 'p1', async () => events.splice(0));
  const options = { prior: [{ label: 'p1', lastUsedAt: now - 30000 }],
    pressure: true, canCollect: true, deadline: now + 30000 };
  const context = { resources: options, touched: new Set(['p1']), selected: 'p1',
    counts: {}, network, canRotate: async () => true };
  const run = (idle = async () => true) => managePages(task, tabs, context, idle, now);
  return { context, options, tabs, events, calls, page, task, run, now };
}

test('on return, collect once for a heavy clean active page; apply cooldown', async () => {
  const f = await fixture();
  const [sample] = await f.run();
  assert.deepEqual(f.calls, ['Runtime.getHeapUsage', 'HeapProfiler.collectGarbage', 'Runtime.getHeapUsage']);
  assert.equal(sample.heapBytes - sample.afterBytes, 56 * MiB);
  f.options.prior = [{ ...sample, lastUsedAt: f.now - 31000 }];
  await f.run();
  assert.equal(f.calls.length, 3);
  const normal = await fixture();
  normal.options.pressure = false;
  await normal.run();
  assert.deepEqual(normal.calls, ['Runtime.getHeapUsage']);
});

test('never inspect a background, untouched, mixed, protected, busy or recently used page', async () => {
  for (const change of [
    f => f.tabs[0].active = false,
    f => f.tabs.push({ label: 'p2', openedBy: 'unknown' }),
    f => f.context.touched.clear(),
    f => f.context.canRotate = async () => false,
    f => f.context.counts.semantic = { attempted: 1 },
    f => f.context.memo = false,
    f => f.options.prior[0].lastUsedAt++,
    f => f.options.canCollect = false,
    f => f.options.deadline = f.now + 1000,
    f => f.events.push({method:'Network.requestWillBeSent', params:{requestId:'loading',type:'Document'}}),
  ]) {
    const f = await fixture();
    change(f);
    f.task.page = () => { f.calls.push('selected'); };
    await f.run();
    assert.deepEqual(f.calls, []);
  }
  const edited = await fixture();
  await edited.run(async () => false);
  assert.deepEqual(edited.calls, []);
});

test('recheck ownership and activity before collection; tolerate unsupported CDP', async () => {
  for (const condition of ['edited', 'taken', 'switched', 'network']) {
    const f = await fixture();
    f.page.cdp = async method => {
      f.calls.push(method);
      if (condition === 'taken') f.context.canRotate = async () => false;
      if (condition === 'switched') f.tabs[0].active = false;
      if (condition === 'network') f.events.push({method:'Network.requestWillBeSent',
        params:{requestId:'pending',type:'Document'}});
      return {usedSize: 150 * MiB};
    };
    await f.run(async () => condition !== 'edited' || !f.calls.length);
    assert.deepEqual(f.calls, ['Runtime.getHeapUsage']);
  }
  const unsupported = await fixture();
  unsupported.page.cdp = async () => { throw Error('unsupported'); };
  assert.equal((await unsupported.run())[0].unavailable, true);
});

test('network quiet requires completion, not just receipt of headers', async () => {
  const f = await fixture();
  f.events.push({method:'Network.requestWillBeSent',params:{type:'Fetch',requestId:'r',
    wallTime:Date.now()/1000+1,timestamp:1,request:{method:'GET',url:'https://example.test/read'}}},
    {method:'Network.responseReceived',params:{requestId:'r',response:{status:200},timestamp:2}});
  assert.equal(await f.context.network.quiet('p1'),false);
  f.events.push({method:'Network.loadingFinished',params:{requestId:'r'}});
  assert.equal(await f.context.network.quiet('p1'),true);
});
