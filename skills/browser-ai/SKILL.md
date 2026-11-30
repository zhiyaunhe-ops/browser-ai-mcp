---
name: browser-ai
description: 按用友产品版本查找可复用的业务流程，执行页面任务并回读验收结果。涵盖高级版供应商-集团导入入口及 YonBuilder 业务查询。
---

# Browser AI

## 按产品版本选择流程

用目标 URL 判定环境：主机为 IP 地址时归高级版，超级版和旗舰版共用一个分类，ASP 费控归入这一类。其他域名按已确认的产品版本登记，未知可留空。goal 和本步 intent 都填具体业务动作（如「查供应商-集团导入入口」）。高级版查供应商-集团导入入口时先检查返回的脚本简报，中途换步骤用 `script_find`。只查询流程目录时可传 `criteria: []`，读到名称和版本即可回复。执行真实业务时登记独立验收条件。

超级版、旗舰版的 YonBuilder 操作通过 `product_tools` 按 runId 和任务类别查询。用返回的 operation 和参数结构在同一入口调用。查模板字段选择 fields，应用和业务对象选择 metadata，打开已有页面选择 page，交互规则选择 rule，平台命令选择 cli。

## 页面操作与验收

1. 用 `run_begin` 登记目标、URL 和可独立读取的验收条件。有原始会话标识时填入 `sessionSource`。
2. 查看返回的流程与适用条件。匹配的流程可把 `invoke.script` 直接传给 `browser_run`。自定义脚本按当前 ego-browser 的 Page 与 TaskSpace API 编写。
3. 在同一 run 中按顺序执行，用 `run_get` 查看该轮的 `executionId`。定位用友控件时，按页面、表格行和字段缩小范围。核对业务请求时，用 `evidence_query` 读取该轮的 API 记录。
4. 保存后，在单独的 `observe` 轮次重新打开目标记录并读取实际值。写入结果未明时先查原执行和记录现状，再决定下一步。
5. 用 `run_finish` 提交各验收条件的观察引用。匹配填 `succeeded`，确认不符填 `failed`，部分完成或仍待核验时填 `unknown`。用 `partialHandoff.reason` 区分业务未完成（`business_incomplete`）、操作已完成但缺目标回读（`missing_readback`）、现有回读与预设断言不相容（`criteria_mismatch`）。若业务仍有待办，优先选业务未完成。在 `remaining` 写明具体缺口，已回读的步骤列入 `observedSteps`，每项附本 run 的 `observationId`。

## 分步验收

第一步通过后，用同一 run 的 `run_step` 登记下一步的 intent 和独立验收字段；在 verification 中保存上一步的观察引用。标量用 equals；业务要求至少一条记录时用 `{"id":"history","path":"nodes","check":"nonEmptyArray"}`。每步使用唯一的条件 ID。新步骤只能引用开始后的观察。切换步骤查找流程用 `script_find`；有唯一匹配且声明 requiredArray 的流程会自动登记该数组条件，查看返回的 steps 和 criteria 后执行。可将简报中的 context 原样传回。全部步骤满足后才提交 succeeded；当前步骤缺少回读时交接 unknown，记录待核对的字段。

核对单据详情表头总金额时，按本步意图查找表头金额流程并传入预期单号。

## Related documents

- [YonBuilder 页面与业务查询入口](references/yonbuilder.md)

- [页面操作与验收](references/browser-workflows.md)
