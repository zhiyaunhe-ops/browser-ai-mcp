# 浏览器操作与验收

## Windows 会话隔离与连接排查

- **MCP 报 `ENOENT`：** 检查宿主的 `BROWSER_AI_EGO_BIN`。用 `(Get-Command ego-browser.exe -CommandType Application).Source` 找当前入口；若有 `%USERPROFILE%/.local/share/ego/active_version_dir/ego-browser.exe`，配这个不带版本号的原生入口，不要解析链接后再写回版本目录。保存后重连 MCP，才能让已有客户端进程读取新配置。
- **命名服务报 `Failed to connect to ego_cli bootstrap`：** 这是连接失败，不等于未安装或沙箱拦截。先确认本轮得到使用 Ego Lite 的授权。任务要求独立登录态时，用独立数据目录启动命名实例；仅换 TaskSpace 名称不会隔离登录态。启动端把名称写成 `--startup-ego-browser-service=<name>`，连接端才用 `--ego-server-name=<name>`。下面用空目录做连接探针：

```powershell
$name = "ego-check-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
$data = Join-Path ([IO.Path]::GetTempPath()) $name
$app = Join-Path $env:ProgramFiles 'Citro Labs/ego lite/Application/ego.exe'
$instance = Start-Process -FilePath $app -ArgumentList @(
    "--user-data-dir=`"$data`"",
    "--startup-ego-browser-service=$name",
    '--skip-onboarding', '--no-first-run', '--no-default-browser-check'
) -WindowStyle Hidden -PassThru
# 等实例启动后，只探测这个名字；不登录或读取 Cookie。
ego-browser "--ego-server-name=$name" nodejs -e "console.log(process.version, (await listTaskSpaces()).length)"
```

探针结束后关闭本次启动的临时实例。若仍连不上，报告服务名和原始错误，不改用默认 Profile、不反复启动，也不重装。该探针只验证 CLI 的命名路由；目前 MCP 使用默认 Ego 服务，要求独立实例时不要用默认 MCP 执行轮次代替。

## 读取用友页面

| 场景 | 做法 |
|---|---|
| 找不到业务节点 | 先读父页面。检查 `ys.find()` 返回的 `entryPoints`，或用 `ys.entries({framePath,scope})` 找对照表按钮、行内链接和展开控件。 |
| 多行都有同名入口 | 用 `ys.click(name,{rowText,framePath})` 指定该行一个单元格的完整值，再读新页面、弹窗或标签页的标题与业务字段。 |
| 操作栏只在鼠标移入行后出现 | 用 `ys.entries({rowText,framePath,reveal:true})` 揭示入口。已渲染的行若被固定表头挡住，助手会滚动居中，再按同一单元格重新定位。 |
| 找到正确行却只有「删除」 | 查看 `modeActions` 中实际可见的「修改」。需要进入编辑态时，先点页顶「修改」，再读同一行的「对照表」。 |
| 选择多条后统一右移 | 用 `ys.transferState({scope,framePath})` 看左右明细和勾选状态，再用 `ys.transferRight(names,{scope,framePath})` 移动这一批。它核对右侧原有和新增条目。 |
| 可见信息不足 | Agent 先读用友语义层，再按需要使用 ego 原生语义快照 `page.snapshot()`，最后才取视觉截图 `page.screenshot()`。 |

第一次没找到时，Agent 会根据页面上可见的线索继续尝试。它可以等候加载、滚动表格、选中或悬停目标行、展开「更多」或进入编辑态。每一步重新读取目标记录，右移后先核对两侧明细再决定下一步。

`scope` 是现场观察到的 CSS 选择器。`framePath` 是适配器返回的同源框架路径。适配器读取当前渲染的普通 DOM，跨域框架、Shadow DOM 或虚拟列表可能需要进一步观察。穿梭框右栏变更后，业务单据仍需按任务要求确认、保存并复查。

## Browser MCP 工具

| 任务 | 工具 |
|---|---|
| 开始任务，保存目标与验收字段 | `run_begin` |
| 执行操作或独立读取，查询异步结果 | `browser_run`、`run_get` |
| 用后续观察核对结果并结束任务 | `run_finish` |
| 召回流程，读取操作记录和版本 | `memory_search`、`memory_get` |
| 查询已保存的执行证据，起草可复用流程 | `evidence_query`、`recipe_draft` |
| 评估模型读取待办、核对证据并保存评估 | `eval_pending`、`eval_packet`、`eval_submit` |
| 读取某次运行的评估进度、结论和总结 | `run_summary` |
| 对照原始会话，追踪同一问题的历史和后续实测 | `eval_session_context`、`review_history`、`review_observe` |

### Codex 调用结果

在 Codex 的 exec 包装器中，用 `text({ browserOperation: { operation, runId, requestId }, result })` 输出每次调用的返回值。跳过的分支输出同一标识和 `skipped: true, reason`。同一工具有多个动态调用点时，用 `operationIndex` 标记源码中从 1 开始的调用点序号。循环的每次操作使用独立的 requestId。包装器返回 cell ID 时，用 wait 取得结果。

### 记录请求与复用

每个浏览器执行轮次自动收集所操作页面的 XHR 和 Fetch 请求。用 `run_get` 查看本轮的 `networkCapture`。用 `evidence_query` 传入同一个 `runId`、`executionId` 和 `view: "api"` 可看方法、路径、查询参数名、请求体结构及响应状态。草稿的 `requestEvidence` 带回请求样本和证据 ID。样本超过 30 条时，用原任务的 `evidence_query` 翻页读取其余记录。下次任务命中这条流程记忆或页面提醒时，可以用返回的 `sourceRunId` 查回当时的请求。

工作流优先复用业务含义和参数已核实的请求，并保留可定位到同一目标的页面操作。只读请求失败可切换页面路径。写入超时或响应丢失时，先重新打开目标并核对业务值，避免再按一次保存。抓到 HTTP 200 后仍需核对返回数据或持久化后的业务字段。

同一轮脚本主动调用 `page.events()` 仍能读取原始事件。轮次结束时 MCP 读取剩余缓冲，跨轮查询请使用 `evidence_query`。采集范围限本轮使用的页面，响应可能在轮次结束后才到达；缺失的响应、请求体或超限记录会体现在采集结果里。

## 页面提醒

每轮 `browser_run` 成功后，MCP 按本轮操作的页面匹配已保存的提醒。例如费用导入和导入结果共用一个网址时，可以分别按弹窗标题保存两条提醒。命中的摘要随执行结果的 `pageMemos` 返回，异步执行可从 `run_get` 读取同一结果。打开弹窗后结束这一轮，下一轮准备文件或提交时就能用到提醒。

通过 `run_finish` 的 `updates` 保存规则。下面是一条示例，路径、标题和要求应替换成现场确认的内容。

```json
{
  "baseRevision": 0,
  "entry": {
    "scope": "page",
    "key": "expense-import-template",
    "name": "费用导入模板",
    "summary": "准备文件时，将费用项目编码列保留为文本，以保留前导零。",
    "match": { "path": "/expenses", "dialogTitle": "费用导入" }
  }
}
```

匹配条件同时生效。弹窗标题按可见窗口的实际标题精确匹配；省略标题时可用路径或 hash 匹配独立页面。规则沿用记忆库的版本管理，标为 `stale` 后停止随页面返回。

## Related documents

- [AI 操作入口](../SKILL.md)
评审使用 `mcp-evaluation` skill，连接 `browser-ai-review` MCP。

### 脚本目录索引与步骤条件

流程包可以声明 `match.goalGroups`（组内任选、组间全部满足）、与导航节点无关的 `match.nodeIndependent`、排除词 `match.excludedContext`。把同义业务表达放在同一组，例如“轨迹”和“流转记录”。只读包用 `purpose: "observe"`；若调用方必须读回非空列表，可用 `requiredArray` 声明结果路径。未知或允许空结果的查询应按业务含义自行登记条件。需要同源相对请求的只读包可显式声明 `pagePreparation: "same-origin"`：仅在当前执行页不在 `run_begin` 登记的 URL origin 上时打开该 URL，已在同源页面时保留现状。只有同时声明 `purpose: "observe"` 和该项的流程会准备执行页；未声明的只读流程、写入流程和手写 code 继续使用调用方已选的页面。

目录索引复用内容及摘要，根据目录和各包文件的变化刷新。实际调用时重新核对所选包的版本与内容摘要。查找输入支持简报返回的 url、`context.pageLabel`、node、productVersion 和 intent；`context.pageLabel` 是业务流程页面名，`browser_run.pageLabel` 只接受 Ego 托管页标签（如 p1），省略时使用 run 默认页。显式查询的 intent 优先。
