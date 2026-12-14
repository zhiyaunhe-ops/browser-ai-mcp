'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { join } = require('node:path');
const { ScriptCache } = require('../src/script-cache');

const cache = new ScriptCache({ proceduresDir: join(__dirname, '../procedures') });
const input = { reportId: 'example123', traceId: '0123456789abcdef' };

test('BPR intent distinguishes recording from scoped diagnostics', () => {
  for (const [goal, purpose, id] of [
    ['BPR 开始录制', 'execute', 'bpr-recording'],
    ['哈勃 停止录制', 'execute', 'bpr-recording'],
    ['BPR debug 追踪号', 'observe', 'bpr-trace-debug']
  ]) {
    const matches = cache.match({ edition: '旗舰版', goal });
    const code = cache.code(id, matches[0].version, matches[0].digest);
    assert.match(code, /kitUrl: "file:.*\/scripts\/yonbip-ego-kit\.mjs"/);
    assert.deepEqual(matches.map(m => [m.id, m.purpose]), [[id, purpose]]);
  }
});

function fixture() {
  const info = { bprId: input.reportId, ytid: 'tenant', startTime: '2026-01-01 23:59:59:500',
    endTime: '2026-01-02 00:00:05:000' };
  const data = { bprBaseInfo: info, serviceCalls: [{ children: [{ traceid: input.traceId, spanid: 'child' }] }],
    sqlDetailList: [
      { spanid: input.traceId, beginTs: '00:00:01.000', sqlrownum: '0',
        sql_text: "SELECT id FROM db.bcdc_plan_data_tenant WHERE bill_uniqkey IN ('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') @jdbc:private" },
      { spanid: 'child', sqlrownum: '1', sql_text: 'SELECT * FROM db.mappings' },
      { spanid: 'another', sqlrownum: '0', sql_text: 'SELECT * FROM unrelated' }
    ],
    errorDetailList: [{ spanid: input.traceId, codeStack: 'CustomException 异常方法：check<br/>异常行数：42 private' }]
  };
  const location = new URL('https://global-ymc.yonyoucloud.com/iuap-ymc-server/proxy/server/share/view/' + input.reportId);
  const report = { url: () => location.href, evaluate: (fn, arg) =>
    vm.runInNewContext('(' + fn.toString() + ')(arg)', { arg, location, window: { pageData: data } }) };
  const task = { pages: () => [report] };
  const page = { evaluate: () => 'tenant' };
  return { task, page, info };
}

test('BPR preserves missing versus zero, follows child spans and omits raw data', async () => {
  const { probe } = await import('../procedures/bpr-trace-debug/probe.mjs');
  const { task, page, info } = fixture();
  const debug = traceId => probe({ task, page, input: { ...input, traceId } });
  const result = await debug(input.traceId);
  assert.equal(result.sqlCount, 2);
  assert.equal(result.firstSqlAtSeconds, 1.5);
  assert.equal(result.lookups[0].rows, '0');
  assert.equal(result.tables[1].withRows, 1);
  assert.equal(result.exceptions[0].method, 'check');
  assert.doesNotMatch(JSON.stringify(result), /private|unrelated|_tenant|SELECT/);
  assert.equal((await debug('ffffffffffffffff')).found, false);
  info.ytid = 'different';
  await assert.rejects(debug(input.traceId), /mismatch/);
});

test('only the originating tab may stop its recording', async () => {
  const { probe } = await import('../procedures/bpr-recording/probe.mjs');
  const page = { evaluate: () => ({ workbench: true, owned: false, report: false }) };
  await assert.rejects(probe({ task: { spaceId: 1 }, page, input: { action: 'stop' } }), /ownership/);
});
