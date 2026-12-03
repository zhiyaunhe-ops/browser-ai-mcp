---
name: browser-ai-review
description: 独立复核已交接的 browser-ai 运行，按验收条件评审业务结果和工具选择，并跟踪改进与复验。
---

# Browser AI 运行评审

评审会话加载 `browser-ai-review` MCP（启动参数 `--tools review`）。现有会话可通过本仓库的 `scripts/review-provider.js` 按次调用评审工具，标准输入为 JSON 对象 `{"action":"eval_pending","arguments":{}}`。

1. 在执行端使用的数据目录中，用 `eval_pending` 选择待评运行，再用 `eval_packet` 读取目标、验收条件和独立回读。翻页与提交沿用该次交接的 `reviewKey`。
2. 对照原始会话中的请求、用户纠正及最终答复。用 `eval_session_context` 核对会话行号，用 `evidence_query` 核对执行记录和请求。
3. 逐项判断业务结果，单独评价当时可用且获准的工具选择。用 `eval_submit` 提交结论与证据引用。证据不足的项目标记为 `insufficient_evidence`。
4. 评审仓库改进前，在目标 GitHub 仓库用 `gh pr list --state all` 和 `gh pr view` 核对相关开放及已合并 PR、目标分支、实际改动和回归覆盖。已有等效实现时记录 PR，并单独核对现场版本和调用条件。
5. 对需要跟踪的改进，用 `review_improve` 登记问题和验收条件，用 `review_apply` 记录实现版本。执行端在新运行中回读业务结果，评审端据此复验。

## Related documents

- [评审、会话取证与每日评审操作](../../references/browser-eval.md)
- [执行与交接](../../SKILL.md)

分步回归同时验证正例与负例：第一步通过后，第二步缺观察、引用第一步的观察或只读到空数组时，分别核对成功交接是否被拒绝。保留拒绝的错误码和最终 outcome；另用有效的后续观察检查能否恢复。

提炼高频只读查询时，按[独立 run 排名与留出验证](../../references/browser-eval.md#按独立-run-发现并验证只读详情查询)分开训练与复验。记录生成会话、候选摘要、独立回读、构造反例和入缓存结果。

提交 PR 时在[各 PR 的验收记录](../../reviews/browser/pr-evals.md)追加版本、用例、环境、结果、证据出处和未验项。复验保留原结论，现场业务数据与原始会话仅存本地。
