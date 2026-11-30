---
name: iuap-yonbuilder-browser
description: 在 YonBIP 目标环境登录、导航、编辑设计器模板并回读业务结果。
---

# YonBuilder 页面流程

按目标租户与环境选择会话，用应用、业务对象和页面编码定位目标。需要页面时，用 `yonbuilder_open` 打开设计器、预览或服务页面。使用返回的 spaceId 查看当前页面。编辑时按模板 ID 定位目标并独立读取保存后的字段。

## 读取业务单据

已知租户、业务单据与目标字段时，先在 browser-ai MCP 用 `run_begin` 登记业务目标和应用 URL，检查 `scriptCache.matches`。宿主按需提供工具时，可按这些名称发现工具。若开始时没有适用流程，或后来换了查询步骤，用 `script_find` 传入 runId 和本步业务意图。登记 URL 只建立 run。匹配简报声明同源执行页准备时，可直接调用流程，由 MCP 在首次执行时准备页面。执行参数 pageLabel 只接受 Ego 托管页标签，省略时使用默认页。对于需要同源页面且由调用方准备页面的流程，先用同一 run 的执行页 `page` 打开目标应用（`await page.goto(url)`），确认当前 origin、租户及登录状态。需要登录时使用已授权的目标会话。就绪后，把最近一次匹配返回的 `invoke.script`、`invoke.purpose` 和实际业务参数交给 `browser_run`。若打开页面使简报失效，按当前步骤重新匹配。空白页或未登录导致查询失败时，恢复页面后用同一已匹配流程重新回读。

要求独立复读时，每次现场查询使用不同的 requestId；首读和复读分别执行流程，以 `run_get` 核对各次 observationId、单号与目标字段，按本次观察交接。身份不匹配时保留本次拒绝结果，不能用上一步的金额填充本步。自定义观察须 `return` 业务字段，单独打印到控制台的值无法用于交接。未找到适用流程时，再按业务对象选用 YonBuilder 查询或页面操作。完整执行与交接说明可按名加载已安装的 `browser-ai` skill。

登记验收字段时从流程返回的业务对象根节点取路径。例如流程声明返回 `{billCode, amount}`，单号条件的 path 为 `billCode`。未知的金额先从首读取得，复读核对同一单号和数值。答复前用 `run_finish` 交接本次运行并引用现场观察；预期身份与实际不符时如实交接 `failed`。

YonCode 跨对话继续同一业务时，核对上一条 runId、应用和租户，用 `run_begin.continueFromRunId` 承接仍在保留期内的对应空间。完成交接时保留 runId，供后续对话续接。

## Related documents

- [Browser AI 项目说明](https://github.com/zhiyaunhe-ops/browser-ai-mcp)
