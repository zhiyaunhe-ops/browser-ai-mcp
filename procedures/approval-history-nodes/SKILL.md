---
{
  "id": "approval-history-nodes",
  "name": "审批历史节点轨迹",
  "version": "1.0.1",
  "editions": ["超级版和旗舰版"],
  "description": "按业务单据 businessKey 读取审批历史节点名称，保留顺序和重复项。",
  "productVersion": "YonBIP RBSM",
  "node": "审批历史",
  "nodes": [],
  "purpose": "observe",
  "requiredArray": "nodes",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      [
        "审批",
        "汇签",
        "approval"
      ],
      [
        "轨迹",
        "历史节点",
        "流转记录",
        "汇签",
        "trace"
      ]
    ]
  },
  "flow": [
    "确认目标单据 businessKey",
    "读取审批历史",
    "返回有序节点"
  ],
  "entry": "probe.mjs"
}
---

在目标业务环境传入 args.businessKey。nodes 是已记录的节点名称；审批人、待办和截图需要独立回读。

## Related documents

[执行脚本](probe.mjs)
