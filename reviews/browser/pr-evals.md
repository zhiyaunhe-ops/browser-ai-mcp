# 各 PR 的验收记录

每个 PR 在此追加脱敏记录。写清版本、验收用例、环境、实际结果、业务结论和证据出处。没有找到运行结果时标为「未报告」。复验另记一行，保留先前结论。运行标识、租户、单据和原始会话保存在本地。

## 历史记录

以下按各 PR 的交付记录回填。此处列出的回归覆盖与现场业务验收分别记录，历史结果未经本次重跑。

| PR | 用例与环境 | 验收记录 |
| --- | --- | --- |
| [1](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/1) | 本机会话定位和交付提示 | 有 MCP 交接回归覆盖说明，执行结果未报告。 |
| [2](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/2) | 改进登记、应用、复验关联 | 描述了预期流程，独立复验结果未报告。 |
| [3](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/3) | Toolkit 读取本机评审 | 验收结果未报告。 |
| [4](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/4) | 评审启动时扫描历史 | 性能实测结果未报告。 |
| [5](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/5) | 跨宿主采集 | 当日采得 1,176 条记录，Windows 回补和实际业务效果待核。[当日评审](2026-11-25.md) |
| [6](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/6) | 恢复中断的交接 | 记录了队列、证据包、重复轮询和恢复的回归覆盖，现场复验未报告。 |
| [7](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/7) | Ego Cookie 清理保护 | 回归与 MCP 端到端测试通过，Ego Lite 成功写入并回读合成 Cookie。 |
| [8](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/8) | 包装调用归因、写入超时与业务回读 | 当轮未重跑采集或验证真实单据，历史缺口仍在。[当日评审](2026-11-26.md) |
| [9](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/9) | Cookie 拒绝后的恢复提示 | 专项测试验证错误码和两种恢复提示。 |
| [10](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/10) | main 的目标租户校验 | 合成租户回归，171 项通过、1 项跳过。 |
| [11](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/11) | yoncode 的目标租户校验 | 现场确认身份响应字段，专项 2 项通过，全量 170 项通过、1 项跳过，三个 Node 版本 CI 通过。 |
| [12](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/12) | 执行端与评审端分离 | 已验证默认交接、组合工具列表、文档链接和 Python 评审变更测试。 |
| [13](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/13) | 契约错误、结束回读、采集索引 | 未运行验证，历史调用参数和采集来源不足。PR 已关闭。 |
| [14](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/14) | 观察引用与业务验收归因 | 未重跑采集，未核实最后写入后的独立回读。PR 已关闭。 |
| [15](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/15) | Windows 采集区间及摘要一致性 | 未重新采集，全天覆盖和摘要一致性待核。PR 已关闭。 |
| [16](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/16) | 分步验收、脚本索引 | 179 项通过、1 项跳过。新宿主会话只提交第一步证据时收到 `VERIFICATION_REQUIRED`，最终以 `unknown` 交接。 |

## PR 17 · 只读费用单据详情

- **离线复验。** 在 77 条独立 run 中，5 条曾手写费用单据详情查询，共 60 次。YonCode 根据一个脱敏样例生成 `bill-detail-header-amount@1.0.0`。固定生成内容，用另一条 run 中的字段重建响应，以该 run 后续独立观察作为对照。单号和表头金额均匹配。错单号返回 `bill_code_mismatch`，缺金额返回 `amount_invalid`。通过后入缓存。
- **版本。** 功能提交 `ee2d8ee`，公开测试 184 项通过、1 项跳过，推送及 PR 的三个 Node 版本 CI 均通过。[PR 17](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/17)

### 2026-11-30 · 新 YonCode 会话 UAT 盲测

宿主为 YonCode，执行模型为 `deepseek/deepseek-flash`，已安装流程版本 1.0.0。首轮给出目标环境、单号、记录 ID 和详情查询所需业务参数，要求现场核对并独立回读；次轮保持同一 ID，换成不匹配的预期单号。两次提示均未给出工具名、脚本名、期望金额或操作顺序。

| 验收项 | 结果 | 实际证据 |
| --- | --- | --- |
| 自主发现 | 未通过 | 宿主选了 YonBuilder skill，搜索业务查询工具。完整工具事件中未出现流程候选或脚本查找。 |
| 选择与执行缓存脚本 | 未通过 | 两轮均手写查询，没有按流程版本调用的记录。 |
| 正例业务回读 | 部分通过 | 详情 GET 返回 HTTP 200，单号与表头金额匹配。另一个对照是历史快照，缺少第二次独立现场金额观察。 |
| 反例业务回读 | 通过 | 再次按同一 ID 读取到原单号，明确报告错配，未将原金额归给错误单号。 |
| 收尾 | 未通过 | 正例答复将历史快照计作一次现场核对。两轮均无 MCP run 可交接，无法提交该运行的独立评审包。 |

**合并结论。** 本次自主复用验收未通过。业务接口可读，缓存脚本在本次现场会话中没有被执行。结论来自一条新会话、两个业务提示。工具调用、回执与最终答复的索引保存在本机验收卡。

## Related documents

- [评审操作](../../references/browser-eval.md)
