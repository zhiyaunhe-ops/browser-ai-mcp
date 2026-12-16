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

ASP UAT 在 `run_begin` 用 `browserRole` 指定已绑定的账号（`configuration`、`employee`、`yonyou`），不要同时指定 `profileId`。角色路由会核对实际用户与租户，并使用返回的浏览器槽位。启用 `browserRenew` 且已绑定登录环境时，角色续登在专用工作台进行，遇到人工验证或身份不符即停止。仅指定 `profileId` 时复用现有登录态；需要续登请按原角色新建 run，不重放业务写入。诊断导出用 `python scripts/browser_diagnostics.py`，按曼谷日期写入当前目录。

## 开发

### 在员工菜单打开的 MDF 列表核对单据

只知道页面文字，不知道字段键时，从员工工作台一次查单并读表头：

```json
{"runId":"RUN_ID","purpose":"execute","mdf":{"menu":"菜单全名","billCode":"目标单号","headerLabels":["Total (Incl. Tax)","Cost Department"]}}
```

已在列表时省略 `menu`；已在详情时用 `purpose:"observe"` 和 `mdf:{"headerLabels":["Cost Department"]}`，不重开。可同时用 `headerFields` 查已知键。以上调用都不传 code 或 args。

ASP UAT 普通员工查单：`run_begin` 按角色绑定账号，用返回的实际 `profileId`。把预期姓名、部门全名和工作台标题（或标题前缀）放在 `mdf.employee`，即可在点击前核实现场身份、租户、非管理员标志及菜单，无需拼装页面脚本。例：

```json
{"runId":"RUN_ID","profileId":"实际 Profile","purpose":"execute","mdf":{"menu":"菜单全名","employee":{"name":"员工姓名","department":"部门全名","title":"工作台标题"},"billCode":"目标单号","headerLabels":["Amount"]}}
```

题目另有指定租户 ID 时可填 `employee.tenant`，它只用于比对，不会改绑。用 `result.workbench` 核对返回的姓名、租户、部门、标题和实际菜单；YonCode 的 `queryReceipt.workbench` 也包含此证据。只核入口不进业务时改用 `purpose:"observe"`，在 `mdf` 中只保留 `employee` 和 `menu`。观察只确认已加载的菜单节点，不能代替实际点击和列表回读。

检查 `result.ok` 和 `result.mdf`。按当前活动详情可见的 MDF 表头标签精确匹配，只合并空白，不猜同义词。匹配范围不受 `fieldLabels` 前 36 项预览限制。

- `labelMatches[标签]` 的 `visibleCount` 和 `hiddenCount` 是活动页签里该表头标签的可见和隐藏节点数。`status` 为 `matched` 时，按返回的 `key` 读 `fields[key].display`。按标签只读显示，不额外取原值。
- `hidden` 表示活动页签内只找到隐藏的同名表头标签，不返回隐藏值；`not_visible` 表示未见精确标签；`ambiguous` 表示重名或有多个控件。看到 `lookup.nextAction:"report_gap"` 直接说明缺口，不用近似字段替代。没有可用标签时为 `unavailable`，标签可见但不能读值时为 `unreadable`。

查单自动核对单号和日期，唯一状态标签见 `mdf.statusText`。查单结果及 `run_get(view:"status")` 最新执行的 `lookup` 只覆盖本次回读。`verified` 是同号摘要，`notRendered` 指未渲染，`missing` 列出缺项。所问已齐且 `nextAction:"answer"` 即可答复；正式验收仍需独立观察。不指定字段时只确认单据基本信息；目标中的双下划线控件键及 vdef、ndefnum 数字键会补查标签和状态，不因推断出键而导出字段值。

YonCode 查单时，拿到顶层 `queryReceipt` 就能按 `document`、`fields` 和 `missing` 答复。`answered_with_gaps` 表示已查完本页，部分标签隐藏、重名或没找到。漏传末尾冒号时，`variants` 单列带冒号的可见标签计数，不按近似键取值。仅查询时不用 `run_finish`。

同一连接取到该回包后仍可补查。若此前只有已结束的只读观察且最后一次观察成功，此后没有新步骤或显式交接，连接断开时自动以 `lookup_returned` 进入评估。若宿主先退出，下次执行服务恢复时按原回执补交接。评估可按 `feedback.query.executionId` 定位原结果，业务验收结论仍是 `unknown`。正式验收、此前有其他执行操作、结果不明或只取得轮询摘要时不会自动交接。

组合操作时也可用 `args:{code:"目标单号"}` 加以下脚本：

```js
return await bip.openBill(input.code, { headerFields: ["vouchdate", "nsummny"] });
```

列表控件出现可能早于数据。脚本等待行模型和渲染的单号链接匹配，点击一次，再核对活动页签、详情控件和模型单号。只查当前已渲染的行，不翻页、不改筛选。`bill_not_visible` 不能证明单据不存在；`detail_not_confirmed` 时先检查当前页，不重复点击。批量步骤用 `{do:"openBill", code:input.code}`。成功只表示同号详情已打开。

### 哪些调用可以省略 requestId

- MCP 的 `run_begin` 和 `browser_run(purpose:"observe")` 省略时分别新建 run、获取新观察，并返回生成的 `requestId`。重试原请求时沿用原键；已拿到执行编号则用 `run_get`。
- `browser_run(purpose:"execute", mdf:…)` 省略时，同一 run、相同页签和 MDF 参数的重试复用原执行，调整 `waitMs` 不重复点击。需要新读数用 `observe`；确需再次导航时显式给新键。
- YonCode 的 `mdf.billCode` 查单同时省略 `requestId` 和 `waitMs` 时，MCP 会等到该轮完成，最多 15 秒。其他调用仍默认等 4 秒。显式 `waitMs` 范围仍为 0–5000 毫秒。若仍在执行，用原 `executionId` 查 `run_get`。
- 普通 `run_finish` 会对同轮相同交接去重。脚本执行（`execute` 的 `code`、`codeFile`、`script`）和显式重试清理（`retryCleanup:true`）仍须指定 `requestId`。

### 脚本文件与轻量轮询

`browser_run` 的 `mdf`、`code`、`codeFile`、缓存简报中的 `script` 四选一。`codeFile` 是 **MCP 服务所在机器**上的绝对 UTF-8 文件路径，最多 1 MiB；服务读入文件后仍执行同一套脚本检查和浏览器生命周期。文件内容参与 `requestId` 幂等比较：相同请求重复调用不会再执行，文件内容变更后应为有意的新动作使用新的 `requestId`。读取结果用 `run_get`，不用重发执行请求。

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
