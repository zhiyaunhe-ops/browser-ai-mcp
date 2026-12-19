---
{
  "id": "nccloud-supplier-group-import-prompt",
  "name": "高级版供应商-集团导入入口",
  "description": "读取当前供应商-集团导入入口的菜单、向导或提示，到入口即停止。",
  "version": "1.1.0",
  "editions": ["高级版"],
  "productVersion": "NC Cloud 高级版；具体发行号须由当前现场提供",
  "node": "供应商-集团",
  "nodes": ["10140SUG", "10140SUG_list"],
  "match": {
    "goalGroups": [["供应商", "supplier"], ["导入", "import"], ["提示", "入口", "弹", "菜单", "向导", "信息", "prompt", "menu", "wizard"]],
    "nodeSuppliesFirstGroup": true,
    "excludedContext": ["旗舰", "flagship", "标准版"]
  },
  "flow": ["识别当前页面并核对节点", "已展开则直接读取，否则从工作台进入供应商-集团", "打开导入入口", "重新读取并区分菜单、提示、稳定无提示、无法判断"],
  "entry": "scripts/probe.mjs"
}
---

# 供应商集团导入入口

1. 在已登录的高级版工作台或供应商集团列表开始运行。已知产品发行号时填入 `context.productVersion`。
2. 将当前简报中的 `invoke.script` 传给 `browser_run`，使用 `purpose: "execute"`。其他宿主可直接调用 [probe](scripts/probe.mjs) 的 `probe({ task, page, input })`。
3. 脚本核对节点，进入供应商集团并打开导入入口。读取当前菜单或提示后即停止，文件选择和导入确认属于后续业务步骤。
4. 按本轮返回的 `menu`、`prompt`、`no_prompt` 或 `unknown` 报告所见文本。`no_prompt` 表示本轮观察窗口中页面已稳定。

## Related documents

[入口观察说明](MEMO.md)
