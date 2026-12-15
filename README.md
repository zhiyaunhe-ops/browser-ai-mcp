# browser-ai-mcp

让智能体通过 MCP 和 Ego Lite 操作网页，并用独立回读验收结果。例如，修改单据字段后，重新打开同一张单据，核对字段的实际值，再交给评审方。

## 从这里开始

- 旗舰版/超级版（主力）：批量配置已有单据字段、UDF、编辑公式、枚举和前端脚本，见 [config_sync 调用和回读](config-sync.md)。
- 高级版 / NC Cloud：免菜单直达、期初回读与基础数据只读直查，见 [高级版快车道](ncc-fastpath.md)。

1. [安装服务并连接客户端](install.md)：安装 Node.js 和 Ego Lite，在仓库根目录运行 `npm ci`。
2. 在 YonCode 桌面配置 `node <仓库绝对路径>/src/mcp.js --tools execution --yoncode`。

**做业务：** 使用 [`browser-ai`](SKILL.md) 发现合适的流程、执行获准的操作并回读。已有流程示例：[浏览业务脚本库与收录准则](procedures/README.md)。
- [高级版工作台和业务回读（MCP 和 Ego Lite）](procedures/premium-readbacks/SKILL.md)
- [查看审批历史节点](procedures/approval-history-nodes/SKILL.md)
- [检查供应商集团导入入口](procedures/nccloud-supplier-group-import-prompt/SKILL.md)

经授权排查页面问题时，可以在原页[录制 BPR](procedures/bpr-recording/SKILL.md)，再用[追踪号诊断](procedures/bpr-trace-debug/SKILL.md)核对报告。

**评估结果或比较改法：** 使用 [`mcp-evaluation`](skills/mcp-evaluation/SKILL.md)。问“这次做对了吗”，先核对现有答案与证据；问“换种做法值不值”，再比较质量、耗时和 token。通用评估可以独立安装。复核已交接的 browser-ai 运行时，同一个 skill 会指向[专用操作指南](skills/mcp-evaluation/references/browser-ai-review.md)，评审方仍使用独立 MCP。

## Windows 共享服务

同一 Windows 用户的 `--tools execution --yoncode`、`--tools execution`、`--tools execution --dsh` 和 `--tools review` 可共用进程。各连接保留自己的工具范围和启动配置。用 `node src/yoncode-resident.js --status` 查看连接数；所有客户端退出后用 `--stop-idle` 关闭空闲服务。显式指定数据目录的独立进程不共享。

在 `run_begin` 指定实际 `profileId`。启用身份绑定后，CLI 先核对站点、用户和租户。浏览器续登还需在对应绑定中启用 `browserRenew`，遇到人工验证或身份不符即停止。诊断导出用 `python scripts/browser_diagnostics.py`，按曼谷日期写入当前目录。

## 开发

### 脚本文件与轻量轮询

`browser_run` 的 `code`、`codeFile`、缓存简报中的 `script` 三选一。`codeFile` 是 **MCP 服务所在机器**上的绝对 UTF-8 文件路径，最多 1 MiB；服务读入文件后仍执行同一套脚本检查和浏览器生命周期。文件内容参与 `requestId` 幂等比较：相同请求重复调用不会再执行，文件内容变更后应为有意的新动作使用新的 `requestId`。读取结果用 `run_get`，不用重发执行请求。

执行超时后，原进程稍后退出时会把回执写回原轮次。执行端重新启动时，也会核对已退出宿主留下的未交接轮次，只恢复有停止证据的结果，不会重放操作。缺少有效结果时仍需针对原对象回读；执行结束不代表业务验收通过。

```json
{"runId":"RUN_ID","requestId":"inspect-1","purpose":"observe","codeFile":"C:/work/inspect.mjs"}
```

轮询使用 `run_get({runId, executionId, view:"summary"})`。它返回执行状态、错误、告警、观察 ID 和完整结果的查询指针，不重复返回结果正文。不传 `executionId` 时默认只返回最新一轮，并提供全部轮次的状态计数和 `hasMoreExecutions`。需要多个摘要时可传 `limit`。

后续轮询可把返回的 `changeToken` 放入 `ifChangedSince`；摘要没有变化时只返回 `notModified:true`。这个 token 表示摘要内容未变，不代表完整证据或业务内容没有变化。终态后按 `details.arguments` 查询 `view:"status"` 取得结果和验收依据。一次脚本执行成功不等于业务验收成功。现有 `status` 和不传 `view` 的返回行为保持兼容。

### 按运行导出证据

```sh
node scripts/export-run-evidence.mjs --db /absolute/path/browser-ai.sqlite --run-id RUN_ID --output-dir /absolute/path/new-export
```

`--run-id` 可重复。导出器只读取显式数据库和所选运行，使用参数化 SELECT 和同一个只读 SQLite 快照，不启动浏览器。输出 `entities.jsonl`、`evidence.jsonl` 和含 SQL、绑定参数、条数、缺口及 SHA256 的 `manifest.json`。输出目录必须尚不存在。

导出不裁剪长 payload，并替换凭据值；它保留业务正文，外发前仍需按接收范围处理个人资料。服务端未入库的参数拒绝、宿主确认失败等，需同时提供调用方原始 tool-call/result JSONL。数据库导出不能恢复采集前缺失或已截断的内容。

运行 `npm test`；文档链接用 `npm run check:docs` 检查。已安装 Ego Lite 时可运行 `npm run test:e2e`。

## Related documents

- [安装、升级与 skill 迁移](install.md)
- [浏览器评估报告](reviews/browser/README.md)
- [YonCode 真实会话复核与历史对照案例](references/mcp-evaluation.md)
