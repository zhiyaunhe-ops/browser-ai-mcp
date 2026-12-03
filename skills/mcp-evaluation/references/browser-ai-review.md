# 复核一次 browser-ai 运行

执行方说“已保存”，验收看的是保存后重新读取的目标记录。由独立评审方连接 `browser-ai-review` MCP：在仓库根目录运行 `node src/mcp.js --tools review --data-dir <执行端的数据目录>`。已有会话也可用 `node scripts/review-provider.js`，通过标准输入传入 `{"action":"eval_pending","arguments":{}}`；用 `BROWSER_AI_DATA_DIR` 指向同一目录。

1. **找对交接。** 已知 runId 就用 `eval_packet({runId})`；未知时先用 `eval_pending` 选待评运行。保留首页的 `reviewKey`，翻页和提交都用这次交接的键。返回 `EVAL_STALE` 表示已有新交接，应重新取包。
2. **还原当时的证据。** 按验收条件核对目标对象、实际值与观察顺序。写入要有操作后的独立回读；分步运行不能用上一步的观察证明下一步。用 `eval_session_context` 找用户原话、纠正和最终答复，需要请求或执行明细时再用 `evidence_query`。长运行按执行序号定位第一次可见的偏差。
3. **分别判业务结果和工具选择。** 用 `eval_submit` 逐项提交结论与观察或记录引用，只评价当时可用且获准的工具。结果与预期不符和证据不足要区分；后者标为 `insufficient_evidence`。即使选错了工具，也应按回读如实判断业务是否完成。
4. **只跟踪需要改的问题。** 用 `review_improve` 登记问题和通过条件，实施后用 `review_apply` 记下版本，后续实际使用该版本的独立回读才构成复验。改仓库前用 `gh pr list --state all` 和 `gh pr view` 查目标及维护分支，避免重引已撤回或已有等效实现的改法。合并与现场生效分别核对。

## 哪些反例能挡住误判

- 验分步交接：第一步成功后，第二步缺观察、沿用旧观察或只读到本应非空的空数组，都不能交接为成功。记录拒绝原因与最终 outcome，再用第二步有效观察检查能否恢复。
- 验复用脚本：按独立运行计数，在未参与提炼的运行上对照独立读数，同时保留不应通过的反例。证明宿主会自主复用，还要从真实入口区分发现、选择、执行、回读和收尾；离线验证通过只能说明脚本能处理这些证据。

仓库的 `reviews/browser/pr-evals.md` 记录交付版本、环境、用例、观察结果和未验项。复验追加，不覆盖旧结论。业务数据与原始会话留在本地。

## Related documents

- [评估工作流与改版对照](../SKILL.md)
- [browser-ai 评审协议、会话取证和留出验证](https://github.com/zhiyaunhe-ops/browser-ai-mcp/blob/main/references/browser-eval.md)
