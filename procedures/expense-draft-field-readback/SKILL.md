---
{
  "id": "expense-draft-field-readback",
  "name": "报销草稿字段回读",
  "description": "读取指定费用草稿，只返回预期表头字段与逐项比对结果。",
  "version": "1.0.0",
  "editions": [
    "超级版和旗舰版"
  ],
  "productVersion": "YonBIP 费用管理 PC",
  "node": "费用草稿",
  "nodes": [],
  "purpose": "observe",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      [
        "草稿",
        "draft"
      ],
      [
        "字段",
        "正文",
        "税号",
        "field"
      ],
      [
        "回读",
        "核对",
        "重开",
        "readback",
        "verify"
      ]
    ]
  },
  "flow": [
    "定位指定草稿",
    "核对单号和模板",
    "逐项比对预期值"
  ],
  "entry": "probe.mjs",
  "pagePreparation": "same-origin"
}
---

需要判断「看到了正文」与「保存后仍在」时，传已保存的草稿标识和独立预期值。输入 `id`、`code`、`templateId`（均为字符串）、`billnum`、`serviceCode`、`expected`（字段名到预期标量的映射）。适用于费用服务的表头标量，不将接口值说成界面可见或只读。

- 表单“另存草稿”用 `source:"draftList"`，传实际观察到的 `orgId`、`stranstype`、`sbillno`。只查指定列表页（`pageIndex` 默认 1），按草稿记录 ID 精确匹配，再核对 headcontext 中的单号与模板，不选择列表第一条。
- 已有单据详情用 `source:"billDetail"`，只接受 verifystate 为 0 的单据。业务类型/记录 ID 决定查询目标，再核对返回的单号和模板。提交后的单据不作为草稿证据。

验收条件用 `matches equals true`；缺字段与实际值为 null、false 或 0 的情况分别保留。脚本不保存单据。

## Related documents

- [只读脚本入口](probe.mjs)
