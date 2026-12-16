---
name: browser-ai
description: 用 YonBuilder 查询业务元数据和数据库结构，用 browser-ai MCP 执行浏览器任务并回读业务结果。
---

# Browser AI

## 先定位版本和业务步骤

只核对已有 run 时，不登记新任务。用 `run_get({runId, view:"status"})` 一次读取所问轮次、观察 ID 和最终验收引用；同一 run 包含多轮时不要限定单个 `executionId`。证据齐了就答复，缺什么才补查什么。查看完整历史仍使用不传 `view` 的 `run_get`。

用 `run_begin` 时**先把顶层 `domain_tag` 选好放在最前面**，再传唯一 `requestId`、`goal`、`url`、`criteria`（只查目录传 `[]`）。未指定版本时，网址主机含 `yonyoucloud`（不含 `/nccloud`）自动归入「超级版和旗舰版」，IP 主机或 `/nccloud` 路径自动归入「高级版」；未识别版本时不放开配置工具。选定「高级版」后，MCP 按需弹出高级版 `product_tools` 快车道（详见[高级版快车道](ncc-fastpath.md)）与[高级版回读](procedures/premium-readbacks/SKILL.md)。有匹配流程就先用流程，业务步骤改变时用 `script_find`。

没有匹配流程时，按简报的 `productDiscovery` 和 `routes` 查找操作。在同一 run 用 `product_tools` 的 `action` 列出基础操作，或用 `specialist` 查看审批流、业务流、公式、前端或后端指引。跨单据查询和页面提示分别走后端及前端。只有目录需求时，取得说明就答复，不执行操作。

## YonBuilder 设计器

主驾开始新的设计器任务时先走 `run_begin`。只查入口就在目标中保留这个意图，按返回的 `catalogLookup` 查目录：字段读取、预演、修改直接选 `fields`，设计器原生动作选 `designer`。拿到名称和必要参数即答；需要示例就用目录返回的 `example`，不查设计资料，不调用具体操作或 `run_finish`。不探测 Copilot。只有明确嵌在 YonBuilder 宿主中的副驾继续使用原生宿主入口。见 [YonBuilder 页面流程](yoncode/skills/iuap-yonbuilder-browser/SKILL.md)。

## 查询与配置

- 查应用、业务对象和页面时，指定目标租户与环境，按应用 → 业务对象 → 页面定位。查模板字段用 `yonbuilder_field_get`，预览属性变更用 `yonbuilder_field_preview`，按容器修改并回读用 `yonbuilder_field_set`。
- 查业务实体时，已知完整业务对象编码就调用 `metadata find --biz-obj-code`。只有业务名称时，先用 `erm find --type md.metadata.mdBizObj --keywords <业务名称>`，按应用和业务含义选取完整编码。
- 查当前角色的菜单用 `workbench service list`。查物理表、列、主键和索引用 `yonbuilder_cli` 的 `schema` 入口。建单或配置时，按业务动作选择平台命令，保存后回读目标记录。
- 页面交互使用已获本次任务授权的 Ego Lite。只查本地设计资料时，用 `product_tools({runId, action:"designer", operation:"yonbuilder_design_knowledge", args:{query:"组件与问题"}})`。命中已回答所问就引用版本和文档 ID。`defaultSource: none` 只表示没有静态默认值，不能推断省略配置时的运行行为。

CLI 返回 `401/S5999` 时，暂停依赖该会话的请求。按部署规程续登原账号，核对站点、租户和用户后先回读一个原字段，再恢复查询。不能续登时报告阻塞，不换账号或工具绕过权限；写入结果不明时先查原执行。

## 页面操作与验收

按部署支持的身份选择方式建立会话，使用返回的实际 Profile ID，不从显示名推算。写入前核对当前业务账号；账号不符时停止操作。

配置账号和测试账号分别使用已有的 Ego Lite Profile，可同时登录同一站点。新建或导入前先数，本机最多 3 个；已满时只复用匹配的 Profile。[如何核对本轮账号](references/browser-workflows.md#多账号测试)

1. 用 `run_begin` 登记目标、URL 和可独立读取的验收条件。有原始会话标识时填入 `sessionSource`。
2. 查看返回的流程与适用条件。匹配的流程可把 `invoke.script` 直接传给 `browser_run`。自定义脚本按当前 ego-browser 的 Page 与 TaskSpace API 编写。
3. 在同一 run 中按顺序执行，用 `run_get` 查看该轮的 `executionId`。定位用友控件时，按页面、表格行和字段缩小范围。核对业务请求时，用 `evidence_query` 读取该轮的 API 记录。
4. 保存后，在单独的 `observe` 轮次重新打开目标记录并读取实际值。写入结果未明时先查原执行和记录现状，再决定下一步。
5. 用 `run_finish` 提交各验收条件的观察引用。匹配填 `succeeded`，确认不符填 `failed`，部分完成或仍待核验时填 `unknown`。用 `partialHandoff.reason` 区分业务未完成（`business_incomplete`）、操作已完成但缺目标回读（`missing_readback`）、现有回读与预设断言不相容（`criteria_mismatch`）。若业务仍有待办，优先选业务未完成。在 `remaining` 写明具体缺口，已回读的步骤列入 `observedSteps`，每项附本 run 的 `observationId`。

## Related documents

- [评估入口：复核结果或比较改法](skills/mcp-evaluation/SKILL.md) · [YonCode 回归题与每日复核](references/mcp-evaluation.md)
- [浏览器工具、字段操作与批量验收](references/browser-workflows.md)
- [安装](install.md) · [项目说明](README.md)

## 分步验收

第一步通过后，用同一 run 的 `run_step` 登记下一步的 intent 和独立验收字段；在 verification 中保存上一步的观察引用。标量用 equals；业务要求至少一条记录时用 `{"id":"history","path":"nodes","check":"nonEmptyArray"}`。每步使用唯一的条件 ID。新步骤只能引用开始后的观察。切换步骤查找流程用 `script_find`；有唯一匹配且声明 requiredArray 的流程会自动登记该数组条件，查看返回的 steps 和 criteria 后执行。可将简报中的 context 原样传回。全部步骤满足后才提交 succeeded；当前步骤缺少回读时交接 unknown，记录待核对的字段。

核对单据详情表头总金额时，使用[表头金额查询流程](procedures/bill-detail-header-amount/SKILL.md)并传入预期单号。

- [YonBuilder 页面与业务查询入口](yoncode/skills/iuap-yonbuilder-browser/SKILL.md)
