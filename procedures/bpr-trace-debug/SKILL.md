---
{
  "id": "bpr-trace-debug",
  "name": "BPR 追踪号诊断",
  "version": "1.0.0",
  "description": "从工作台已打开的报告或停止录制后的弹窗读取指定追踪号。args:{reportId,traceId}。返回 SQL 表计数、零行次数、异常位置和预算匹配键；不导出原始日志。",
  "editions": [
    "超级版和旗舰版"
  ],
  "productVersion": "YonBIP PC",
  "node": "工作台",
  "nodes": [],
  "purpose": "observe",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      [
        "BPR",
        "哈勃",
        "Hubble"
      ],
      [
        "调试",
        "debug",
        "追踪号",
        "trace",
        "SQL",
        "诊断报告"
      ]
    ]
  },
  "flow": [
    "原工作台核对租户",
    "定位报告及追踪号",
    "汇总 SQL 和异常"
  ],
  "entry": "probe.mjs"
}
---

使用全球站工作台原页发起。报告标签需位于同一 Ego 空间，也可以保留停止录制后的报告弹窗。在「录制回放」跳到 `firstSqlAtSeconds` 前 2 秒，核对画面里的单据和动作。没有可定位的 SQL 时该值为 null。

`found` 只说明有该追踪号的 SQL 或日志明细，不能当作业务成功。`empty` 和 `withRows` 分别统计返回零行和正行数的语句次数，COUNT 查询返回一行不表示命中一笔业务。`lookups` 只列预算方案按单个单据匹配键查询的记录。多条匹配或截断时到报告核对。

## Related documents

[执行脚本](probe.mjs)
