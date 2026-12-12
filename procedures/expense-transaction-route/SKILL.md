---
{
  "id": "expense-transaction-route",
  "name": "电话补贴交易入口核对",
  "version": "1.0.0",
  "description": "从当前会话的通用费用交易目录查服务编码。args.target 为准确的名称、交易 ID、交易编码或服务编码。不代表菜单可见或已验收。",
  "editions": [
    "超级版和旗舰版"
  ],
  "productVersion": "YonBIP 费用管理 PC",
  "node": "费用交易目录",
  "nodes": [],
  "purpose": "observe",
  "pagePreparation": "same-origin",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      [
        "电话补贴",
        "电话费",
        "telephone allowance",
        "phone allowance",
        "电话津贴",
        "通信补贴"
      ],
      [
        "菜单",
        "入口",
        "交易类型",
        "transaction type",
        "native menu",
        "service code",
        "menu route"
      ]
    ],
    "excludedContext": [
      "修复",
      "补充",
      "修改交易",
      "新增交易",
      "保存并提交",
      "修订脚本",
      "只查入口",
      "修订入口",
      "脚本修订",
      "保存报错",
      "保存时提示",
      "员工端新建",
      "核对表头",
      "不触碰电话费"
    ]
  },
  "flow": [
    "查询交易目录",
    "核对唯一交易与服务编码"
  ],
  "entry": "probe.mjs"
}
---

在目标身份的已登录工作台使用，例如 `{"target":"Telephone Allowance"}`。查询接口只读，不创建单据。只有唯一、精确匹配才返回 `status: identified`；按需核对交易 ID、服务编码和发布标志。名称按当前语种提供。此结果不能作为普通员工可见性或保存成功的证据。

## Related documents

[只读查询脚本](probe.mjs)
