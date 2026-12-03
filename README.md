# browser-ai-mcp

通过 MCP 和 ego lite 操作浏览器、回读业务结果并保存执行证据。可用于通用网页操作、用友页面和 YonBuilder 配置，也支持独立评估与改进复验。

## 快速上手

1. 安装 ego lite 和受支持的 Node.js 版本。
2. 克隆仓库，在仓库根目录运行 `npm ci`。
3. 在 YonCode 桌面配置 `node <仓库绝对路径>/src/mcp.js --tools execution --yoncode`；其他客户端可照常使用 `node <仓库绝对路径>/src/mcp.js`。平台配置和首次验证见[安装指南](install.md)。

## 开发

运行 `npm test`。安装 ego lite 后可运行 `npm run test:e2e`，文档链接可用 `npm run check:docs` 检查。

要比较两版工具工作流，或定位耗时和 token 花在哪，可以单独使用 [MCP 提效评估 skill](skills/mcp-evaluation/SKILL.md)。它也适用于 API、CLI 和后台作业，不需要安装 browser-ai。

## Related documents

- [AI 操作入口](SKILL.md)
- [业务脚本库与收录准则](procedures/README.md)
- [浏览器评估报告](reviews/browser/README.md)
- [浏览器 Eval · 2026-11-26](reviews/browser/2026-11-26.md)
