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
git clone --branch yoncode --single-branch https://github.com/zhiyaunhe-ops/browser-ai-mcp.git
cd browser-ai-mcp
```

也可以先在仓库切到 **yoncode** 分支，再选择 **Code → Download ZIP** 并解压。已有源代码时，直接在含 `package.json` 和 `package-lock.json` 的目录打开终端。

```sh
npm ci
node src/mcp.js --help
```

`npm ci` 会按锁文件安装 MCP SDK、Acorn、Zod 及其依赖。看到 `Transport: MCP stdio` 后，继续配置客户端。

本机 Eval 需要 Python 3.11+。MCP 自带 YonClaw Toolkit 的评估模块；安装此仓库后，其他 AI 可以用同一个本机数据目录读取交接、提交评估并追踪后续实测。已有独立 Toolkit 的用户可用 `BROWSER_AI_REVIEW_TOOLKIT` 指定外部 `runtime/review.py`，用 `BROWSER_AI_REVIEW_PYTHON` 指定解释器。

评估 AI 可从 `eval_packet.sessionSearch` 取得当前机器的候选日志目录；详见[在本机找回对应会话](references/browser-eval.md#在本机找回对应会话)。

升级时用新版 Browser MCP 打开一次原数据目录。它为已有评估提供 `browser_review_attempts_v1` 和 `browser_review_evidence_v1` 两个只读日志视图，供 Toolkit 读取原评估、验收条件和证据引用。

## 在 YonCode 业务工作区启用 Shell 入口检查（Windows）

审批预测由 `product_tools` 的 `workflow_bill_predict` 执行，无需启动浏览器。要让 YonCode 拒绝已识别的业务 CLI 和直接 Ego 命令，同时保留普通 PowerShell，可把 [业务入口钩子](yoncode/hooks/yoncode-business-entry.ps1) 注册为业务工作区 PowerShell、Bash 的 `PreToolUse` 命令。

已经为这两个工具注册了 `require-ego-lite.ps1` 的工作区，可以将 [安装脚本](yoncode/hooks/install-yoncode-business-entry.ps1) 和业务入口钩子一起复制到该工作区的 `tools` 目录，然后用 PowerShell 7 运行安装脚本。它在原钩子上接入检查，仅对这个工作区生效。这是工具调用检查，不是操作系统网络隔离。

## 生成本机的 MCP 配置

保持终端在同一目录。先按系统找到 ego 可执行文件。

**Windows PowerShell**

```powershell
$egoBin = (Get-Command ego-browser.exe -CommandType Application -ErrorAction Stop).Source
```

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

在 **YonCode 桌面**复现按需目录模式时，保留上述绝对路径、原有环境变量和服务名，将 `args` 设为 `["<仓库绝对路径>/src/mcp.js", "--tools", "execution", "--yoncode"]`。该入口通过 `product_tools` 发现组件操作；结束运行后按 YonCode 会话状态安排空间清理，保留 30 秒续接窗口。未传 `--yoncode` 的既有入口仍提供原有直连工具和 ASP 工作台操作。

保存后，重启客户端管理的 MCP 服务，让客户端持有 Node 进程。使用默认数据目录即可，通常无需另外配置启动目录。

默认的 `browser-ai` 仅提供执行工具。评审会话单独启用同一入口的 `--tools review`，服务名使用 `browser-ai-review`，数据目录与执行端一致。操作见[已交接运行的评审指南](skills/mcp-evaluation/references/browser-ai-review.md)。

## 可选的 YonBuilder 与流程目录

若用 YonCode 按需加载 skill，可将下面这段加入工作区现有的 `AGENTS.md`，让新会话直接找到只读入口：

> 可用宿主的 `mcp` 直接调用 `browser-ai` 的已知工具。目录或资料查询先用 `run_begin({requestId, goal, url, domain_tag, criteria:[]})` 登记，版本未知时省略 `domain_tag`。只查入口用 `product_tools({runId, action})`：字段选 `fields`，原生动作选 `designer`，拿到所需参数就答复。查设计资料用 `product_tools({runId, action:"designer", operation:"yonbuilder_design_knowledge", args:{query:"组件与问题"}})`，命中已回答所问就引用文档 ID 和版本。复核已有 run 则直接用 `run_get({runId, view:"status"})`，证据齐了不补查，也不调用 `run_finish`。实际执行页面操作仍须获得本次任务授权。

Extract the portable CLI archive locally. Set `BROWSER_AI_PORTABLE_ROOT` to its extracted `yon-tools` directory and `BROWSER_AI_YONBUILDER_WORKSPACE` to the authenticated workspace. The server runs the scripts in `iuap-apcom-cli/scripts/` with the Node executable in `bin/`. Existing plugin installations can continue using `BROWSER_AI_YONBUILDER_ROOT`.

默认从仓库的[业务脚本库](procedures/README.md)加载脚本。要使用自己的目录，将 `BROWSER_AI_PROCEDURES_DIR` 指向该目录；它会替代默认目录。如果两边的脚本都需要，把所需的完整脚本包放在该目录下，与已有脚本平级。每个包用 `SKILL.md` 的 JSON 前置元数据声明 ID、版本、入口和匹配条件（`goalTerms` 或 `match.goalGroups`）；入口导出异步函数 `probe({ task, page, input })`。

## 确认安装成功

在客户端的工具列表中找到 `run_begin`、`browser_run`、`run_get` 和 `run_finish`。再把下面这句话交给已连接的 Agent，确认它能通过桌面浏览器完成一次读取。

> 用 browser-ai 打开 https://example.com/，读取网页标题，核对标题是否为 Example Domain，然后结束任务。告诉我实际读到的标题和 runId。

结果应含网页标题 `Example Domain` 和这次的 `runId`。

## 注册或升级 skill

将仓库根目录的 `SKILL.md` 作为 `browser-ai` 操作入口。将完整的 `skills/mcp-evaluation` 目录单独注册为评估入口。只做通用评估时，安装后者即可，无需启动浏览器。不要把整个脚本库注册成宿主 skill；流程包由 MCP 按业务意图匹配。

旧版若单独注册过 `browser-ai-review` **skill**，改用 `mcp-evaluation`，并移除旧 skill 的扫描入口。保留同名的 **MCP 服务**、`--tools review` 参数和原数据目录；已有交接和评审记录继续从那里读取。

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

### 从本机补丁版本统一到 GitHub

部署以 `yoncode` 的明确提交为准。先从该提交准备一个干净目录，在该目录运行 `npm ci`、`npm test` 和 `npm run check:docs`；不再从旧发布目录复制源码覆盖新版本。检查 `git rev-parse HEAD` 和 `git status --short`，记录提交及源码无本机修改的结果。

客户端继续使用原来的 `BROWSER_AI_DATA_DIR`（或 `--data-dir`）、Ego 可执行文件、工作区和 Profile 配置，只切换 `src/mcp.js` 的绝对入口。原数据目录与 Profile 不放进 Git，也不由升级脚本复制或重置。在现有执行正常结束后重新连接对应 MCP 客户端，核对新进程入口和真实 `tools/list`，用临时数据目录完成一次 stdio 握手。已有客户端连接不会因为 Git 合并自动加载新源码。

### 可选的员工入口快照

YonCode 模式可通过 `BROWSER_AI_ASP_MENU_SNAPSHOT` 指向源码目录外的绝对 JSON 文件。配置后，`run_begin` 增加可选的 `employeeRoute`，按完整菜单名称、服务编码或交易类型标识匹配快照；不会启动浏览器。快照需包含 `menu: { capturedAt, items: [...] }` 与 `vpa: { capturedAt, byBill: { <单据编码>: { rows: [...] } } }`。

返回值带两份快照时间、匹配条目和 `liveVerified: false`。它只帮助找入口，不证明当前账号有权限、菜单仍已发布或业务验收通过。未收录也不能证明入口不存在；继续从目标员工的真实菜单核对。快照缺失或格式错误会在创建 run 前返回明确错误。实际菜单数据由使用方保存在外部数据目录，不随源码提交。

ego lite 随桌面应用独立更新，更新后用 `ego-browser skill` 阅读当前指南。分析 DSH 历史压缩日志是可选功能，仅在读取 `.zstd` 文件时需要带 `zstdDecompressSync` 的 Node（22.x 从 22.15 起，或 23.8 及以上）。[Node.js Zstd 说明](https://nodejs.org/api/zlib.html#zlibzstddecompresssyncbuffer-options)

## Related documents

- [功能概览与使用入口](README.md)

## 在登记时读取字段目录或设计资料

已知 YonBuilder 产品版本、只查不执行时，照常向 `run_begin` 提供 `requestId`、`goal`、`url`、`domain_tag` 和 `criteria: []`。需要字段目录就加 `catalog: "fields"`；需要设计资料就加 `designQuery: "PC 表格 纵向合并"`。两者选一。返回的 `lookupResult` 是目录或带出处的检索结果，不需要重复调用；字段目录与单独调用 `product_tools({runId, action:"fields"})` 相同，保留可引用的目录示例、必填参数和完整 schema。

仅枚举离线设计器目录仍使用 `product_tools({runId, action:"designer"})`。读取实际页面注册的动作是另一项操作，必须打开并获授权的设计器。核对历史结果仍直接使用 `run_get`。

## 本地设计知识

用 Python 和 PyYAML 运行 `python scripts/import-luban-design.py <luban-docs-版本目录>`，从本机导出的 inventory.json、knowledge-index.yaml 和对应 YAML 安装设计资料。数据保存在本地 .runtime 目录。直接调用 `yonbuilder_design_knowledge` 或经 `product_tools` 查询时，排序只取决于检索串和资料版本；要限定 PC、移动端或具体组件，把它写进 query。优先使用命中项的 property 或 excerpt；需要更多上下文才按 id 读全文；已知组件可同时传 id 和 property 查单项属性。
