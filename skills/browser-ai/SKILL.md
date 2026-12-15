---
name: browser-ai
description: 启动 MCP 时先按 domain_tag 锁定用友产品版本，再走对应版本的 product_tools 快车道或可复用流程，执行页面任务并回读验收结果。
---

# Browser AI

## 第一步：启动 MCP 时先选 `domain_tag`（禁止放到最后）

调用 `run_begin` 时，**先把 `domain_tag` 选好放在最前面**。单次任务默认只服务一个版本（除非明确是跨版本对比）；确定 `domain_tag` 后，`product_tools` 和 `script_find` 会直接锁定该版本的快车道：

| 场景 | `domain_tag` 填写值 | 自动识别规则 | 快车道入口 |
| --- | --- | --- | --- |
| **旗舰版 / 超级版（默认主力）** | `超级版和旗舰版` | `*.yonyoucloud.com`（不含 `/nccloud`）自动归入；未填时 `product_tools` 也默认按此版路由 | `product_tools`（`config_sync`、`fields`、`metadata`、`designer`、`page`、`rule`、`cli`） |
| **高级版 / NC Cloud** | `高级版` | `/nccloud` 路径或 IP 主机自动归入 | `product_tools`（`ncc_core`、`ncc_opening`） |
| **YonBuilder 离线开发** | `YonBuilder` | 显式传入 | `product_tools`（`metadata`、`designer`、`fields`、`cli`） |

项目名和环境名（如 UAT、生产、4317）不要拼入 `domain_tag`。

## 第二步：按版本走快车道与业务流程

1. **看 `run_begin` 返回的 `editionRoute` 和 `scriptCache.matches`。** 优先走本版本内置的 `product_tools` 快车道或已命中流程，不要一上来手写裸 DOM 点按和截图试错。
2. **旗舰版 / 超级版：** 批量配置优先用 [配置快车道](../../config-sync.md)（`product_tools(action:"config_sync")`），其余按动作选 `fields`、`metadata`、`designer`、`page`、`rule` 或 `cli`。
3. **高级版（NC Cloud）：** 优先用 [高级版快车道](../../ncc-fastpath.md)：
   - `product_tools(action:"ncc_core")`：`ncc_search_node`（搜菜单）、`ncc_open`（调 `openapp2.do` 免菜单直达节点）、`ncc_ajax`（走同源加密 `.do` 接口）、`ncc_inspect`（一次读完按钮/表格/弹窗，替代盲查 DOM 和截图）。
   - `product_tools(action:"ncc_opening")`：`ncc_gl_opening_totals`、`ncc_fa_cards_summary`、`ncc_arap_opening_summary`（零 CSS 选择器，直接返回可用于 `run_finish` 的 `observationId`）。
4. **用业务域、对象和动作匹配流程。** 把三者写进 `goal`，例如「供应商管理：查看供应商-集团的导入入口」或「费用管理：核对报销单表头金额」。任务中途换域或换动作，在同一 run 用 `script_find`，将本步业务意图填入 `intent`。只查目录时传 `criteria: []`；实际执行业务时登记独立验收条件。

只问入口时引用目录的操作名、必填参数和示例，不调用具体操作。只查已有验收时，用已有 runId 调用 `run_get(view:"status")` 取回观察与最终引用；不传 view 仍返回完整历史。查询设计资料可用 designer 组的 `yonbuilder_design_knowledge`，引用命中项的版本和文档 ID。离线目录不能证明当前页面已注册哪些动作。

## 页面操作与验收

1. 用 `run_begin` 登记目标、URL 和可独立读取的验收条件。有原始会话标识时填入 `sessionSource`。
2. 查看返回的流程与适用条件。匹配的流程可把 `invoke.script` 直接传给 `browser_run`。自定义脚本按当前 ego-browser 的 Page 与 TaskSpace API 编写。
3. 在同一 run 中按顺序执行，用 `run_get` 查看该轮的 `executionId`。定位用友控件时，按页面、表格行和字段缩小范围。核对业务请求时，用 `evidence_query` 读取该轮的 API 记录。
4. 保存后，在单独的 `observe` 轮次重新打开目标记录并读取实际值。写入结果未明时先查原执行和记录现状，再决定下一步。
5. 用 `run_finish` 提交各验收条件的观察引用。匹配填 `succeeded`，确认不符填 `failed`，部分完成或仍待核验时填 `unknown`。用 `partialHandoff.reason` 区分业务未完成（`business_incomplete`）、操作已完成但缺目标回读（`missing_readback`）、现有回读与预设断言不相容（`criteria_mismatch`）。若业务仍有待办，优先选业务未完成。在 `remaining` 写明具体缺口，已回读的步骤列入 `observedSteps`，每项附本 run 的 `observationId`。

YonCode 启用跨会话续接时，新对话可在上次会话结束后 30 秒内接用原页面。先确认应用和租户，再在 `run_begin` 的 `continueFromRunId` 填写上次交接的 runId，核对当前页面后继续。

Windows 上遇到命名服务连接失败、需要隔离登录态，或升级后 MCP 找不到 ego-browser 时，先查[会话隔离与连接排查](references/browser-workflows.md#windows-会话隔离与连接排查)。命名服务报错不按安装故障处理。

## 分步验收

第一步通过后，用同一 run 的 `run_step` 登记下一步的 intent 和独立验收字段；在 verification 中保存上一步的观察引用。标量用 equals；业务要求至少一条记录时用 `{"id":"history","path":"nodes","check":"nonEmptyArray"}`。每步使用唯一的条件 ID。新步骤只能引用开始后的观察。切换步骤查找流程用 `script_find`；有唯一匹配且声明 requiredArray 的流程会自动登记该数组条件，查看返回的 steps 和 criteria 后执行。可将简报中的 context 原样传回。全部步骤满足后才提交 succeeded；当前步骤缺少回读时交接 unknown，记录待核对的字段。

核对单据详情表头总金额时，按本步意图查找表头金额流程并传入预期单号。

## Related documents

- [复核已交接的运行或比较工作流](../mcp-evaluation/SKILL.md)

- [YonBuilder 页面与业务查询入口](references/yonbuilder.md)

- [页面操作与验收](references/browser-workflows.md)
