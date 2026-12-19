---
{
  "id": "bill-detail-header-amount",
  "name": "单据详情表头金额核对",
  "description": "按记录 ID 查询单据详情，核对预期单号，读取表头总金额。args 需要 detailPath、billnum、serviceCode、id 和 expectedCode。",
  "version": "1.0.1",
  "editions": ["超级版和旗舰版"],
  "productVersion": "bill/detail data envelope",
  "node": "单据详情",
  "nodes": [],
  "purpose": "observe",
  "pagePreparation": "same-origin",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      ["单据", "报销单", "费用单", "bill detail"],
      ["表头金额", "表头总金额", "表头总额", "header amount"],
      ["查询", "核对", "读取", "read", "verify"]
    ],
    "excludedContext": ["写入", "修改金额", "明细金额"]
  },
  "flow": ["核对当前环境和目标记录", "读取单据详情", "核对单号和表头总金额"],
  "entry": "probe.mjs"
}
---

在目标环境已登录的页面使用本流程。传入实际已知的同源详情路径、业务单据编码、服务编码、记录 ID 和预期单号。适用于使用查询参数 terminalType=1 与 locale=zh_CN、返回字段 code 或 billcode 和 nsummny 的单据服务。接口缺少金额、单号不符或业务返回错误时，本轮查询失败。返回 billCode 和数值型 amount，保留合法零金额。按业务需要登记单号、金额的验收条件。

## Related documents

[只读查询脚本](probe.mjs)
