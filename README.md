# browser-ai-mcp

让智能体通过 MCP 和 Ego Lite 操作网页，并用独立回读验收结果。例如，修改单据字段后，重新打开同一张单据，核对字段的实际值，再交给评审方。

## 从这里开始

- 旗舰版/超级版（主力）：[配置快车道：读取模板、预演与应用批量变更](config-sync.md)
- 高级版 / NC Cloud：[分级查找 OpenAPI、查询和修改业务数据、核对网页配置](ncc-fastpath.md)

1. [安装服务并连接客户端](install.md)：安装 Node.js 和 Ego Lite，在仓库根目录运行 `npm ci`。
2. 在 MCP 客户端配置 `node <仓库绝对路径>/src/mcp.js --tools execution`。通用入口支持分版目录、脚本、分级 OpenAPI、网页筛选与独立回读。YonCode 需要页面交接时另加 `--yoncode`。
3. 已绑定的客户端用 `run_begin({goal:"只查字段修改入口"})`，默认旗舰版。高级版传 `domain_tag:"高级版"`。有网址就传原 `url`，普通站点只开放网页操作。两版共用任务入口，工具、脚本和回读按 `runId` 隔离。

**做业务：** 使用 [`browser-ai`](skills/browser-ai/SKILL.md) 发现合适的流程、执行获准的操作并回读。可直接使用的只读流程：
- [高级版工作台和业务回读（MCP 和 Ego Lite）](procedures/premium-readbacks/SKILL.md)
- [查看审批历史节点](procedures/approval-history-nodes/SKILL.md)
- [检查供应商集团导入入口](procedures/nccloud-supplier-group-import-prompt/SKILL.md)
- [核对单据表头金额](procedures/bill-detail-header-amount/SKILL.md)
- [核对已保存报销单的税额、发票和 OCR 明细](procedures/expense-invoice-readback/SKILL.md)
- [查询电话补贴的交易和服务编码](procedures/expense-transaction-route/SKILL.md)

经授权排查页面问题时，可以在原页[录制 BPR](procedures/bpr-recording/SKILL.md)，再用[追踪号诊断](procedures/bpr-trace-debug/SKILL.md)核对报告。

**评估结果或比较改法：** 使用 [`mcp-evaluation`](skills/mcp-evaluation/SKILL.md)。问“这次做对了吗”，先核对现有答案与证据；问“换种做法值不值”，再比较质量、耗时和 token。通用评估可以独立安装。复核已交接的 browser-ai 运行时，同一个 skill 会指向[专用操作指南](skills/mcp-evaluation/references/browser-ai-review.md)，评审方仍使用独立 MCP。

每个执行端 MCP 连接跨 run 共用 **2 个 AI 页面**。优先复用当前页。需要对照时用 `const next = await task.newPage()`。满额时，系统先打开新页，再关闭同一空间最早可回收的 AI 页。例如 p1、p2 已打开时，新开 p3 后保留 p2、p3。本轮用返回的 next；下一轮未指定标签时自动使用 p3。`pageUsage.closed` 和 `pageUsage.defaultPage` 记录变化。网站自行弹出的页面在成功轮次结束时整理。

用户页、固定空间、检测到未保存编辑的页面和结果不明的操作不自动轮换。找不到可回收页时，用 `await task.tabs()` 查看可复用的页。YonCode 已用完的空间通过 `run_finish({runId, outcome, keepPages: []})` 明确交还，通常保留 30 秒供接续。可用内存低于 6 GiB 时，交还 5 秒后检查能否提前回收；低于 3 GiB 时立即检查。只有所有页都属于 Agent 且通过空闲检查才提前关闭。新 run 需要额度时优先回收最早交还的空闲空间。省略 keepPages 时保留原会话结束后的回收策略。

可用物理内存低于 3 GiB 时，共享服务依次启动新空间，已有空间和原生 API 仍可并行使用。用原 executionId 查询排队中的轮次。此时显式交还的空间会提前检查，只有全部页面都属于代理且没有检测到编辑或忙碌状态才会关闭。

### Ego Lite 资源管理

页面空闲至少 30 秒后，Agent 回到同一页完成只读操作，才可能检查 JavaScript 堆。只检查本轮实际使用的当前页，不逐页唤醒后台标签。固定、混有用户页、已有写入、等待人工、检测到编辑或未完成请求时跳过。堆占用达到 128 MiB（可用物理内存低于 6 GiB 时为 64 MiB）才请求垃圾回收，每页两次检查至少间隔 120 秒。此操作不冻结、重载或关闭页面。原有的交还和页数上限规则另行生效。

用 `run_get` 的 `view: "status"` 查看对应执行的 `pageUsage.pages`。按 run 和标签记录最后使用时间；有实测值时才返回 `heapBytes` 和 `afterBytes`。下方状态命令的 `pageResources` 汇总本版本后台的检查和回收次数，`heapDeltaBytes` 只统计前后均成功测量的 JS 堆差值。安装 [Windows 内存采样器](native/README.md) 后，`egoMemory` 显示整机 Ego 进程的即时私有工作集和提交量；渲染进程可能为多页共用，不能把进程内存当作某一页的占用。

Windows 下运行 `node src/yoncode-resident.js --status`，用 `sessions` 查看当前连接数，`spaceStarts` 查看等待或正在启动的空间，`retiringHosts` 查看尚未退出的旧后台。新后台每分钟只复查仍忙的旧后台，待连接、在途操作和回收任务全部结束再通知它退出。默认使用 Node 连接；[Rust 连接器](native/README.md)可单独试用。

## 旗舰版 OpenAPI

在已绑定的站点，用 `run_begin` 一次返回本次查询需要的证据。`browserRole` 换成已授权的身份；`goal` 写明对象和动作。只查路径用 `apiLookup:"catalog"`，只核对入参用 `apiLookup:"definition"`，取数才用 `apiRead:{select:[…]}`。

```json
{"goal":"核对个人借款单明细的必填参数","browserRole":"configuration","apiLookup":"definition"}
```

```json
{"goal":"查询费用项目列表第一条的编码和名称","browserRole":"configuration","apiRead":{"select":["code","name"],"limit":1}}
```

- `candidates` 列出实际授权的应用和路径；`lookupResult` 返回请求定义或数据。同名接口有歧义时先核对业务模块。列表、树、单条明细与批量明细分开匹配。
- 有 run 和明确的接口 ID 时，直接用 `product_tools` 的 `flagship_api_read`，把 `apiId`、`application`、`select`、`limit` 和精确条件（如 `where: {code:"A01"}`）放在 `args`。服务按定义填入请求层级、分页和字段清单，返回前再核对条件。复杂请求仍用 `flagship_api_query`。
- 精确查询先看 `match.status`：`matched` 表示有行通过条件核对；`empty` 表示本次返回空列表，到此结束。`mismatch` 只说明当前页的定位键都不匹配；`unverified` 表示回执不足以核实，不能据此判定记录不存在。不要移除条件或换其他编码试查。
- 已确认业务对象全名时可加 `formulaUri`。只有精确条件在原始响应中唯一命中且返回了 `id` 时，才按该 ID 补查 `apiMissing`。仅在目标中提到对象名时，`nextCall` 是下一步建议，不会自动执行。
- 如果只收到了 `supplementTemplate`，先核对原问题是否给了对象全名。已知时补齐同一 run 的 `product_tools` 参数：已选出 `id` 就用 `uri` 和 `fields` 直接补查，否则沿用原条件，填 `formulaUri` 和 `select`。只列仍需核实的字段。对象未知时直接说明缺项。
- 分字段看证据：`rows` 是接口结果，`formula.results` 展示每项回执。首次查询和 `run_get` 都会缩短超长报错，完整回执仍保存在原执行记录中。`supplemented` 只列公式成功且确实返回的字段，`null` 表示已查到空值；其他公式失败不影响这些字段。`unresolved` 列出补查仍未成功的字段。`relatedFlags` 是相关布尔标志的原名和实测值，例如 `stopStatus:false` 表示未停用，不代表接口返回了 `enabled`。
- 只读查完直接答复；正式验收另按 `criteria` 回读，不因查询返回就声明通过。

例如，`run_begin` 的目标写“查询一个有银行信息的客户”。指定已授权的 `browserRole` 后，若该身份的索引唯一匹配已发布的客户列表查询，直接把 `editionRoute.start.arguments` 传给 `product_tools`。登记本身不查客户数据。未指定角色时先看 `editionRoute.example`；有多个授权时按 `candidates` 确认应用。

- `bankInfo:true` 在网关返回的当前页内先按非空银行名称或账号筛选，再按 `select` 选列和 `limit` 限行。默认示例只取编码和名称。结果的 `bankInfo` 给出扫描行数和命中字段路径。`bank_fields_not_returned` 表示未识别到银行字段；`no_match_on_page` 只表示本页未命中。
- 一次列齐 `select`。同一接口多页用 `flagship_api_batch`，例如 `{"apiId":"<查询 ID>","select":["code","name"],"requests":[{"data":{"pageIndex":1,"pageSize":100}},{"data":{"pageIndex":2,"pageSize":100}}]}`。最多 4 组并发读取，按输入顺序返回 `pages`。
- 查一条明细，已知对象全名和唯一键时，可以一次请求拿到接口结果和缺项的公式回执。给 `flagship_api_query` 传 `{"apiId":"<明细查询 ID>","data":{"id":"1001"},"select":["code","name","org.code"],"formulaFallback":{"uri":"demo.Customer","key":"id","value":"1001"}}`。用实际接口的入参和对象全名替换示例值。`select` 只列接口和公式含义相同的字段（最多 12 个）；`rows` 保留接口值，`apiMissing` 列出接口缺项，`formula.results` 按字段给出原始结果。公式失败时 `ok:false`，保留接口已取到的字段。
- 只在原始结果恰有一条且返回键值吻合时补查。`null`、`false`、`0` 和空字符串都是已返回的值。空页、键不符、多条结果或网关失败不会触发公式；`limit:1` 不能代替唯一键。分组、银行筛选、偏移和结构预览不能与补查混用。
- 已确认接口不覆盖、已知对象全名和唯一键时，直接用 `flagship_formula_query`，例如 `{"uri":"bd.bill.TransType","key":"id","value":"1001","fields":["code","name"]}`。同一 run 复用已核验的只读会话，字段去重后最多并发 3 个；任一完成后立即读下一项，按输入顺序返回。最后才按需查页面；明确要求页面核对时直接按页面流程办理。

`timings` 用毫秒计。登记区分角色核验、创建或恢复运行、选路；网关区分目录读取、准备、认证、请求响应和结果处理；公式区分会话核验和 CLI 调用。CLI 时间包含子进程和网络，网关响应时间包含网络和服务端处理。并发请求的耗时不能相加，`totalMs` 不包含客户端连接 MCP 的时间。

在已绑定的 UAT 用独立的 `browserRole` 开新 run，再用 `product_tools`，操作参数放在 `args`。控制台查询会重新打开该 run 的工作台，勿与未保存的编辑共用页面。

1. 授权变化后先执行 `flagship_api_sync`，按租户和用户合并 API Document 和启用应用的授权（单页应用列表，每应用最多 2,000 条）。按名称、路径搜索无需全量建索引。要在整个目录按方法、读写类型或发布状态过滤时，先用 `flagship_api_index` 核对所有授权 ID 的运行定义。
2. `flagship_api_catalog` 支持组合搜索，例如 `{"keyword":"客户详情","granted":true}`。`部门列表` 和 `部门 列表` 都会同时匹配对象与动作。用 `offset`、`limit` 翻页。将 1–6 个候选 ID 一起交给 `flagship_api_describe`，如 `{"apiIds":["<ID1>","<ID2>"],"responseFields":["code","org.code"]}`。`coverage` 按 `data.recordList` 或 `data` 对比声明的字段，未声明不代表实际不返回。省略 `responseFields` 可看完整定义。多个应用授权同一接口时指定 `application`。未发布接口不能执行。
3. 读写分流参考平台 apiType 和接口名称，属于推断。GET 也能修改数据。按 contract.operation 选择入口。kind 为 unclassified 时，先核对业务用途和授权；执行走写入通道，不能视为只读。
4. `flagship_api_query` 示例：`{"apiId":"<目录中的查询 ID>","data":{"pageIndex":1,"pageSize":500},"select":["name","email"],"limit":500}`。rowsAt 相对响应 data，默认识别 recordList。nextOffset 表示当前页还有未展示行。部分行缺字段时补 null，统计 missingCounts。
5. `flagship_api_execute` 传 apiId、非空业务参数和本站唯一 requestId，破坏性操作先确认。检查批量明细及异步任务，再用独立查询核对目标。执行中或结果不明时，先用原 executionId 调 run_get，不得换键重发。

业务请求直连应用网关。data 用于 GET 参数或 POST 的 JSON、表单字段；queryParams 追加查询参数，pathParams 按声明替换路径占位符。multipart 文件放在 files 数组，每项含 field、name、type、base64。长整数 ID 请传字符串。

首次使用或令牌过期时，原身份在 API Call 授权详情页签名，令牌按租户、用户和应用在进程内复用。首次访问、索引更新及每次写入前核对接口定义。401 清除令牌，403 核对授权。

## 开发

本仓库统一在 `main` 维护。默认启动使用版本目录；YonCode 使用 `node src/mcp.js --tools execution --yoncode`，无需切换分支。角色绑定的工作台续登、查询回执和空间交接按宿主启用。独立配置继续支持显式 CLI 会话和指定目标租户。

### 在其他网页填写筛选条件

在 `run_begin` 登记目标网址。普通网站不要求用友产品版本。用同一轮 `browser_run` 填写、点击并等待结果，选择器来自实际页面：

```json
{"runId":"RUN_ID","requestId":"filter-1","purpose":"execute","web":{"steps":[{"do":"fill","selector":"#code","value":"A01"},{"do":"click","selector":"button.search","text":"查询"},{"do":"waitFor","selector":"#result-code","value":"A01"}]}}
```

同源内嵌页面在 `web.frames` 按从外到内的顺序传 iframe 选择器。每步要求唯一可见目标，失败即停止；查看 `result.ok`、`failedAt` 和 `trace`，不要重放已提交的动作。只做回读用 `purpose:"observe"` 和 `waitFor`。保存后另起一轮回读，不能把输入框变值当作保存成功。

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


运行 `npm test`；文档链接用 `npm run check:docs` 检查。已安装 Ego Lite 时可运行 `npm run test:e2e`。

## Related documents

- [安装、升级与 skill 迁移](install.md)
- [浏览器评估报告](reviews/browser/README.md)
- [业务脚本库](procedures/README.md)
- [多账号与工作台验收](references/browser-workflows.md)
- [YonCode 运行评估示例](references/mcp-evaluation.md)
- [YonCode 原有技能入口](yoncode/skills/iuap-yonbuilder-browser/SKILL.md)
- [双版本 OpenAPI 单接口发布与授权](scripts/openapi-release.md)
