---
name: iuap-yonbuilder-browser
description: 在 YonBIP 目标环境登录、导航、编辑设计器模板并回读业务结果。
---

# YonBuilder 页面流程

## 主驾设计器

1. 用 `run_begin` 登记目标环境和任务。只查工具入口时，原生动作选 `product_tools({runId, action:"designer"})`，字段读取、预演、修改直接选 `action:"fields"`。拿到所需名称和参数就答复，不调用具体操作，不打开页面或结束 run。
2. 确需操作页面且已获授权时，用 `action="metadata"` 确认应用、业务对象及页面标识。在同一 run 的 Ego 托管页打开核实过的设计器 URL，后续动作沿用同一页标签。
3. 调用 `product_tools({runId, action:"designer", operation:"yonbuilder_designer_action", args:{requestId,pageLabel}})`，省略内层 `action` 以列出当前页注册的 `ai.*` 动作及输入参数。用 `run_get` 取得执行结果。执行指定动作时在 `args` 内传动作名和 `payload`，每轮使用新的 `requestId`。
4. 写入前核对目标模板 ID。明确要求保存时才保存，之后独立回读同一模板的属性。已有的模板字段、交互规则分别从 `fields`、`rule` 目录选择。需要原生动作但当前页没有注册时，报告缺口，不探测 Copilot。

已确认嵌在 YonBuilder 宿主中的副驾使用自己的原生入口。只查组件属性和设计指南则用 `yonbuilder_design_knowledge`，无需打开设计器。单独打开预览或服务页面可用 `yonbuilder_open`，回读时把它返回的空间 ID 传给 `yonbuilder_current_page`。

## 读取业务单据

已知租户、业务单据与目标字段时，先在 browser-ai MCP 用 `run_begin` 登记业务目标和应用 URL，检查 `scriptCache.matches`。宿主按需提供工具时，可按这些名称发现工具。若开始时没有适用流程，或后来换了查询步骤，用 `script_find` 传入 runId 和本步业务意图。登记 URL 只建立 run。匹配简报声明同源执行页准备时，可直接调用流程，由 MCP 在首次执行时准备页面。执行参数 pageLabel 只接受 Ego 托管页标签，省略时使用默认页。对于需要同源页面且由调用方准备页面的流程，先用同一 run 的执行页 `page` 打开目标应用（`await page.goto(url)`），确认当前 origin、租户及登录状态。需要登录时使用已授权的目标会话。就绪后，把最近一次匹配返回的 `invoke.script`、`invoke.purpose` 和实际业务参数交给 `browser_run`。若打开页面使简报失效，按当前步骤重新匹配。空白页或未登录导致查询失败时，恢复页面后用同一已匹配流程重新回读。

要求独立复读时，每次现场查询使用不同的 requestId；首读和复读分别执行流程，以 `run_get` 核对各次 observationId、单号与目标字段，按本次观察交接。身份不匹配时保留本次拒绝结果，不能用上一步的金额填充本步。自定义观察须 `return` 业务字段，单独打印到控制台的值无法用于交接。未找到适用流程时，再按业务对象选用 YonBuilder 查询或页面操作。完整执行与交接说明可按名加载已安装的 `browser-ai` skill。

登记验收字段时从流程返回的业务对象根节点取路径。例如流程声明返回 `{billCode, amount}`，单号条件的 path 为 `billCode`。未知的金额先从首读取得，复读核对同一单号和数值。答复前用 `run_finish` 交接本次运行并引用现场观察；预期身份与实际不符时如实交接 `failed`。

## Related documents

- [Browser AI 项目说明](https://github.com/zhiyaunhe-ops/browser-ai-mcp)
