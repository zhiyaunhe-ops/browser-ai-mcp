# 安装 browser-ai

在运行 ego lite 的同一台电脑上安装 browser-ai，让支持 stdio 的 MCP 客户端启动它。完成后，客户端可以调用工具读取真实网页，并将执行记录保存在本机。

## 准备桌面环境

1. 安装带 npm 的 Node.js，可选当前 LTS。服务使用内置 SQLite，支持 Node 22.x 的 22.13.0 及以后版本，以及从 23.4.0 起的更高版本。[Node.js 下载](https://nodejs.org/en/download) · [SQLite 版本说明](https://nodejs.org/api/sqlite.html)
2. 在 Windows 或 macOS 安装并打开 ego lite，完成首次设置以注册 `ego-browser` 命令。Linux 桌面支持仍在上游路线图中。[ego lite 下载](https://lite.ego.app/) · [支持平台](https://github.com/citrolabs/ego-lite#quick-start)
3. 打开新的终端，运行下面的命令。`nodejs` 那一行应输出 `ego-browser ready`，最后一行会显示本机 ego 版本的操作指南。

```sh
node --version
npm --version
ego-browser nodejs -e "console.log('ego-browser ready')"
ego-browser skill
```

## 安装服务

从公开仓库克隆当前版本。

```sh
git clone https://github.com/zhiyaunhe-ops/browser-ai-mcp.git
cd browser-ai-mcp
```

也可以在仓库选择 **Code → Download ZIP** 并解压。已有源代码时，直接在含 `package.json` 和 `package-lock.json` 的目录打开终端。

```sh
npm ci
node src/mcp.js --help
```

`npm ci` 会按锁文件安装 MCP SDK、Acorn、Zod 及其依赖。看到 `Transport: MCP stdio` 后，继续配置客户端。

本机 Eval 需要 Python 3.11+。MCP 自带 YonClaw Toolkit 的评估模块；安装此仓库后，其他 AI 可以用同一个本机数据目录读取交接、提交评估并追踪后续实测。已有独立 Toolkit 的用户可用 `BROWSER_AI_REVIEW_TOOLKIT` 指定外部 `runtime/review.py`，用 `BROWSER_AI_REVIEW_PYTHON` 指定解释器。

产品版本识别使用 MCP 随附的规则，外部评审程序不改变执行目录。高级版业务查询的独立应用与 Windows 依赖见[高级版绑定说明](ncc-fastpath.md)。

评估 AI 可从 `eval_packet.sessionSearch` 取得当前机器的候选日志目录；详见[在本机找回对应会话](references/browser-eval.md#在本机找回对应会话)。

升级时用新版 Browser MCP 打开一次原数据目录。它为已有评估提供 `browser_review_attempts_v1` 和 `browser_review_evidence_v1` 两个只读日志视图，供 Toolkit 读取原评估、验收条件和证据引用。

## 生成本机的 MCP 配置

保持终端在同一目录。先按系统找到 ego 可执行文件。

**Windows PowerShell**

```powershell
$egoBin = (Get-Command ego-browser.exe -CommandType Application -ErrorAction Stop).Source
```

Windows 若已注册 `%USERPROFILE%/.local/share/ego/active_version_dir/ego-browser.exe`，保留这个不带版本号的入口。不要把它解析为 `Application/<版本>/ego-browser.exe` 后写入配置，否则 Ego Lite 更新可能移除旧目录。

**macOS 终端**

```sh
egoBin="$(command -v ego-browser)"
```

接下来，两种系统都运行下面这段命令。它会输出可复制的 JSON，其中包含本机 Node、服务入口和 ego 的绝对路径。

```sh
node -e "
const server = {
  command: process.execPath,
  args: [require.resolve('./src/mcp.js')],
  env: { BROWSER_AI_EGO_BIN: process.argv[1] }
}
console.log(JSON.stringify({ mcpServers: { 'browser-ai': server } }, null, 2))
" "$egoBin"
```

在客户端的 MCP 设置中添加名为 `browser-ai` 的 **stdio** 服务。使用 JSON 的客户端将输出中的 `browser-ai` 条目合并到已有的 `mcpServers` 下，使用表单或其他配置格式的客户端分别填入 `command`、`args` 和 `env`。

保存后，重启客户端管理的 MCP 服务，让客户端持有 Node 进程。使用默认数据目录即可，通常无需另外配置启动目录。

### 核对用友版本分流

所有执行客户端都用 `browser-ai`。同一连接可交替处理两版任务，目录和脚本按 run 隔离。要让不同客户端共用默认站点，可在 MCP 数据目录（默认 `~/.browser-ai`）建立 `edition-sites.json`，只填站点，不放账号、密钥或会话：

```json
{
  "flagship": "https://global.yonyoucloud.com",
  "advanced": "https://erp.example.test"
}
```

用实际地址替换示例。显式 `url` 优先，其次使用客户端自身的站点绑定，最后使用共享站点。站点配置不授予登录身份。用以下两条登记检查分流，不会打开浏览器：

- `run_begin({goal:"只查字段读取入口"})` 取客户端 `baseUrl` 或 `flagship`，回执为 `超级版和旗舰版`，字段目录分组是 `fields`。
- `run_begin({goal:"只查应付单接口定义",domain_tag:"高级版"})` 取绑定环境的 `ASP_BIP_UAT_URL` 或 `advanced`，接口目录分组是 `ncc_openapi`。

没有站点配置时直接传实际 `url`。普通网页用 `browser_run.web`。只在启动端已配置菜单快照时提供 `employeeRoute`；页面仍须核实当前身份和权限。

默认的 `browser-ai` 提供通用执行、发现与验收工具。确定产品版本后，`product_tools` 按当前 run 和业务动作返回可用操作及参数，客户端可在同一入口调用。完整工作台集成使用 `--tools all`。评审会话单独启用同一入口的 `--tools review`，服务名使用 `browser-ai-review`，数据目录与执行端一致。操作见[已交接运行的评审指南](skills/mcp-evaluation/references/browser-ai-review.md)。

## 仅查操作目录和设计资料

纯查询工作区把服务的启动命令设为 `node src/mcp.js --tools query`。只注册 `product_query` 和 `yonbuilder_design_knowledge`，不打开业务运行库，不提供业务执行、观察或交接工具。Windows 用 Node 直接启动这个配置。混合工作区保留原启动命令，也能直接调用 `product_query`。

例如 `product_query({"goal":"旗舰版审批预测"})` 返回操作名和完整参数结构；已知名称可用 `product_query({"operation":"workflow_bill_predict"})` 只取一项。返回的 `inputSchema` 是具体操作的契约，其中的 `runId` 不是查询所需的参数。读取真实单据或验证保存结果仍需执行入口。

如果客户端按工具名检索，或模型常要先列分组再查操作，纯查询工作区可改用 `node src/mcp.js --tools query-direct`。这个配置只列 10 个工具：8 个常用分组、本地设计资料和覆盖全部分组的 `search`。例如 `lookup_approval_workflow({})`、`lookup_template({})`、`lookup_openapi({"domain_tag":"高级版"})`。也可用 `search({"query":"审批预测"})`，查询高级版时可显式加 `"domain_tag":"高级版"`。

每项操作的 `required` 和 `optional` 分别按参数名列出契约；数组元素的约束在 `items` 中。运行时的条件要求见操作说明。`example` 是可重复调用的只读示例。此配置仍可查本地设计资料，不注册业务操作。依赖 `product_query` 或需要原始 JSON Schema 的客户端继续用 `query`。

## YonCode 的执行空间

安装与更新统一使用 `main`。普通客户端继续用 `node src/mcp.js`，YonCode 使用 `node src/mcp.js --tools execution --yoncode`。启用绑定后以 `browserRole` 指定原账号，按返回的实际 `profileId` 操作；仅指定槽位时不自动登录。独立配置仍可给出 CLI 会话和目标租户。

要在 YonCode 启用跨会话续接，请在 `browser-ai` 的启动参数中追加 `--yoncode`。YonCode 将会话标记为完成时，已交接的 MCP run 对应的 Ego Lite space 保留 30 秒。清理进程通过本机 YonCode Kanban 识别该次交接，无法关联时用 MCP 连接退出时间兜底。已有空间且执行已停止的未交接运行也可进入延迟清理，其业务状态待核验。正在执行、等待人工操作或执行结果不确定的 run 需要先解决相应状态。

清理任务和截止时间存入同一数据目录。到期后，独立进程核对空间的 ID 和名称，只关闭仍由智能体控制且未固定的原空间。后续 MCP 启动可重新检查原进程已退出的待清理项。要承接上一次业务，请在 `run_begin` 指定上一条 `continueFromRunId`，并核对应用与租户。成功承接后由新 run 管理该 space。

## 可选的 YonBuilder 与流程目录

Extract the portable CLI archive locally. Set `BROWSER_AI_PORTABLE_ROOT` to its extracted `yon-tools` directory and `BROWSER_AI_YONBUILDER_WORKSPACE` to the authenticated workspace. The server runs the scripts in `iuap-apcom-cli/scripts/` with the Node executable in `bin/`. Existing plugin installations can continue using `BROWSER_AI_YONBUILDER_ROOT`.

Set `BROWSER_AI_PROCEDURES_DIR` to an operator-controlled directory of procedure folders. Each folder has a `SKILL.md` with JSON front matter between `---` lines, containing `id`, `version`, `description`, `nodes`, `goalTerms`, `entry`, and optionally `productVersion`, `node` and `flow`. The entry exports an async `probe({ task, page, input })`. Use optional `editions` to restrict a procedure to exact run edition tags. See the [header amount procedure](procedures/bill-detail-header-amount/SKILL.md).

## 确认安装成功

在客户端的工具列表中找到 `run_begin`、`browser_run`、`run_get` 和 `run_finish`。再把下面这句话交给已连接的 Agent，确认它能通过桌面浏览器完成一次读取。

> 用 browser-ai 打开 https://example.com/，读取网页标题，核对标题是否为 Example Domain，然后结束任务。告诉我实际读到的标题和 runId。

结果应含网页标题 `Example Domain` 和这次的 `runId`。

## 注册或升级 skill

只注册 `skills/browser-ai`（操作）与完整的 `skills/mcp-evaluation` 目录（评估）。只做通用评估时，安装后者即可，无需启动浏览器。不要把整个脚本库注册成宿主 skill；流程包由 MCP 按业务意图匹配。

旧版若单独注册过 `browser-ai-review` **skill**，改用 `mcp-evaluation`，并移除旧 skill 的扫描入口。保留同名的 **MCP 服务**、`--tools review` 参数和原数据目录；已有交接和评审记录继续从那里读取。

从 v1.2.4 升级时，如果既有集成从同一连接直接调用执行和评审工具，给该连接追加 `--tools all`。新安装默认只暴露执行工具；评审方可单独使用 `--tools review`。

## 常见安装问题

| 现象 | 处理 |
|---|---|
| 找不到 `node:sqlite` | 用 `node --version` 确认终端的 Node 版本。升级后重新生成客户端配置，让它使用同一版本。 |
| 报错找不到 `@modelcontextprotocol/sdk`、`acorn` 或 `zod` | 在服务入口所属仓库的根目录执行 `npm ci`，等待命令正常退出。 |
| 工具已列出，首次调用浏览器却报 `ENOENT` | 在完成 ego lite 首次设置后新开的终端中找到可执行文件，重新生成配置。Windows 的 `BROWSER_AI_EGO_BIN` 应指向原生 `.exe`。 |
| 终端手动启动 `node src/mcp.js` 后一直等待 | 该进程正在等待标准输入中的 MCP 请求。用 Ctrl+C 退出，再让客户端按配置启动服务。 |
| 安装目录移动后客户端连不上 | 在新目录运行 `npm ci` 并重新生成 MCP 配置，再重启服务。 |

## 数据与更新

服务按 `--data-dir` 参数、`BROWSER_AI_DATA_DIR` 环境变量、用户主目录下的 `.browser-ai` 依次选择数据目录。该目录包含 `browser-ai.sqlite` 和 `executions/` 下的执行记录。

若需自定位置，在客户端的 `args` 数组末尾依次添加 `"--data-dir"` 和数据目录的绝对路径。更新服务时继续使用原数据目录，即可保留任务和流程记忆。

Git 安装可在仓库根目录执行 `git pull --ff-only` 和 `npm ci`。ZIP 安装则解压新版本并在新目录执行 `npm ci`，重新生成配置后重启客户端管理的服务。

ego lite 随桌面应用独立更新，更新后用 `ego-browser skill` 阅读当前指南。分析 DSH 历史压缩日志是可选功能，仅在读取 `.zstd` 文件时需要带 `zstdDecompressSync` 的 Node（22.x 从 22.15 起，或 23.8 及以上）。[Node.js Zstd 说明](https://nodejs.org/api/zlib.html#zlibzstddecompresssyncbuffer-options)

## Related documents

- [功能概览与使用入口](README.md)

## 在登记时读取字段目录或设计资料

已知 YonBuilder 产品版本、只查不执行时，照常向 `run_begin` 提供 `requestId`、`goal`、`url`、`domain_tag` 和 `criteria: []`。需要字段目录就加 `catalog: "fields"`；需要设计资料就加 `designQuery: "PC 表格 纵向合并"`。两者选一。返回的 `lookupResult` 是目录或带出处的检索结果，不需要重复调用；字段目录与单独调用 `product_tools({runId, action:"fields"})` 相同，保留可引用的目录示例、必填参数和完整 schema。

仅枚举离线设计器目录仍使用 `product_tools({runId, action:"designer"})`。读取实际页面注册的动作是另一项操作，必须打开并获授权的设计器。核对历史结果仍直接使用 `run_get`。

## 本地设计知识

用 Python 和 PyYAML 运行 `python scripts/import-luban-design.py <luban-docs-版本目录>`，从本机导出的 inventory.json、knowledge-index.yaml 和对应 YAML 安装设计资料。数据保存在本地 .runtime 目录。使用 product_tools 的 designer 分组调用`yonbuilder_design_knowledge`：传 query 搜组件与行为，优先使用命中项的 property 或 excerpt；需要更多上下文才按 id 读全文；已知组件可同时传 id 和 property 查单项属性。
