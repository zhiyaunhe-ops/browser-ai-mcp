---
{
  "id": "expense-invoice-readback",
  "name": "报销税额与发票明细回读",
  "version": "1.0.0",
  "description": "同号核对持久化的税额、税码或 OCR 映射。args：id、code、billnum、serviceCode、expected（header/expense/invoice 的字段预期）；多行用 detailId，核发票须 invoiceNo。仅返回指定字段。",
  "editions": [
    "超级版和旗舰版"
  ],
  "productVersion": "YonBIP 费用管理 PC",
  "node": "费用单据详情",
  "nodes": [],
  "purpose": "observe",
  "pagePreparation": "same-origin",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      [
        "报销",
        "费用行",
        "费用明细",
        "expense",
        "发票"
      ],
      [
        "税额",
        "税码",
        "VAT",
        "OCR",
        "发票映射",
        "tax code"
      ],
      [
        "核对",
        "回读",
        "重开",
        "验收",
        "验证",
        "verify",
        "readback",
        "reopen"
      ]
    ],
    "excludedContext": [
      "修改税码",
      "新增税码",
      "绑定 OCR",
      "绑定OCR",
      "只查入口",
      "编辑模板",
      "配置转换",
      "save and submit",
      "转换模板",
      "conversion-template",
      "报销单模板",
      "默认模板",
      "不可选",
      "字段可见",
      "发票来源",
      "显示设置"
    ]
  },
  "flow": [
    "读取同号详情",
    "唯一定位费用行或发票",
    "逐项核对持久值"
  ],
  "entry": "probe.mjs"
}
---

用于已知单据的持久值核对，不证明前端控件可见。登记验收条件 `matches = true`。只在已获授权的角色下查询。

例如核对税额与发票：`{"id":"42","code":"B-42","billnum":"expense","serviceCode":"expenses","invoiceNo":"I-1","expected":{"header":{"ntaxmny":7},"expense":{"ntaxmny":7},"invoice":{"ntaxmny":7}}}`。多费用行提供 `detailId`，其余情况必须唯一；核对 OCR 映射时按实际字段名设置费用行预期。分开核对费用行和发票，不据此推断两者的绑定关系。

## Related documents

[只读查询脚本](probe.mjs)
