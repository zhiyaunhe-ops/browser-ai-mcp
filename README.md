# browser-ai-mcp

让智能体通过 MCP 和 Ego Lite 操作网页，并用独立回读验收结果。例如，修改单据字段后，重新打开同一张单据，核对字段的实际值，再交给评审方。

## 从这里开始

- 旗舰版/超级版（主力）：[配置快车道：读取模板、预演与应用批量变更](config-sync.md)
- 高级版 / NC Cloud：[高级版快车道：免菜单直达、期初回读与基础数据只读直查](ncc-fastpath.md)

1. [安装服务并连接客户端](install.md)：安装 Node.js 和 Ego Lite，在仓库根目录运行 `npm ci`。
2. 在 MCP 客户端配置 `node <仓库绝对路径>/src/mcp.js`。默认是执行模式；启动 `run_begin` 时先确认 `domain_tag`（`yonyoucloud` 网址自动归入旗舰版，IP/`/nccloud` 自动归入高级版），确认版本后再走 `product_tools` 快车道。

**做业务：** 使用 [`browser-ai`](skills/browser-ai/SKILL.md) 发现合适的流程、执行获准的操作并回读。可直接使用的只读流程：
- [高级版工作台和业务回读（MCP 和 Ego Lite）](procedures/premium-readbacks/SKILL.md)
- [查看审批历史节点](procedures/approval-history-nodes/SKILL.md)
- [检查供应商集团导入入口](procedures/nccloud-supplier-group-import-prompt/SKILL.md)

- [核对单据表头金额](procedures/bill-detail-header-amount/SKILL.md)
- [核对已保存报销单的税额、发票和 OCR 明细](procedures/expense-invoice-readback/SKILL.md)
- [查询电话补贴的交易和服务编码](procedures/expense-transaction-route/SKILL.md)

经授权排查页面问题时，可以在原页[录制 BPR](procedures/bpr-recording/SKILL.md)，再用[追踪号诊断](procedures/bpr-trace-debug/SKILL.md)核对报告。

**评估结果或比较改法：** 使用 [`mcp-evaluation`](skills/mcp-evaluation/SKILL.md)。问“这次做对了吗”，先核对现有答案与证据；问“换种做法值不值”，再比较质量、耗时和 token。通用评估可以独立安装。复核已交接的 browser-ai 运行时，同一个 skill 会指向[专用操作指南](skills/mcp-evaluation/references/browser-ai-review.md)，评审方仍使用独立 MCP。

## 开发

运行 `npm test`；文档链接用 `npm run check:docs` 检查。已安装 Ego Lite 时可运行 `npm run test:e2e`。

## Related documents

- [安装、升级与 skill 迁移](install.md)
- [浏览器评估报告](reviews/browser/README.md)
- [YonCode 维护分支及业务脚本库](https://github.com/zhiyaunhe-ops/browser-ai-mcp/tree/yoncode/procedures)
