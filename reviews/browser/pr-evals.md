# 各 PR 的验收记录

每个 PR 在此追加脱敏记录。写清版本、验收用例、环境、实际结果、业务结论和证据出处。没有找到运行结果时标为「未报告」。复验另记一行，保留先前结论。运行标识、租户、单据和原始会话保存在本地。

## 历史记录

以下按各 PR 的交付记录回填。此处列出的回归覆盖与现场业务验收分别记录，历史结果未经本次重跑。

| PR | 用例与环境 | 验收记录 |
| --- | --- | --- |
| [1](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/1) | 本机会话定位和交付提示 | 有 MCP 交接回归覆盖说明，执行结果未报告。 |
| [2](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/2) | 改进登记、应用、复验关联 | 描述了预期流程，独立复验结果未报告。 |
| [3](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/3) | Toolkit 读取本机评审 | 验收结果未报告。 |
| [4](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/4) | 评审启动时扫描历史 | 性能实测结果未报告。 |
| [5](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/5) | 跨宿主采集 | 当日采得 1,176 条记录，Windows 回补和实际业务效果待核。[当日评审](2026-11-25.md) |
| [6](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/6) | 恢复中断的交接 | 记录了队列、证据包、重复轮询和恢复的回归覆盖，现场复验未报告。 |
| [7](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/7) | Ego Cookie 清理保护 | 回归与 MCP 端到端测试通过，Ego Lite 成功写入并回读合成 Cookie。 |
| [8](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/8) | 包装调用归因、写入超时与业务回读 | 当轮未重跑采集或验证真实单据，历史缺口仍在。[当日评审](2026-11-26.md) |
| [9](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/9) | Cookie 拒绝后的恢复提示 | 专项测试验证错误码和两种恢复提示。 |
| [10](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/10) | main 的目标租户校验 | 合成租户回归，171 项通过、1 项跳过。 |
| [11](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/11) | yoncode 的目标租户校验 | 现场确认身份响应字段，专项 2 项通过，全量 170 项通过、1 项跳过，三个 Node 版本 CI 通过。 |
| [12](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/12) | 执行端与评审端分离 | 已验证默认交接、组合工具列表、文档链接和 Python 评审变更测试。 |
| [13](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/13) | 契约错误、结束回读、采集索引 | 未运行验证，历史调用参数和采集来源不足。PR 已关闭。 |
| [14](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/14) | 观察引用与业务验收归因 | 未重跑采集，未核实最后写入后的独立回读。PR 已关闭。 |
| [15](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/15) | Windows 采集区间及摘要一致性 | 未重新采集，全天覆盖和摘要一致性待核。PR 已关闭。 |
| [16](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/16) | 分步验收、脚本索引 | 179 项通过、1 项跳过。新宿主会话只提交第一步证据时收到 `VERIFICATION_REQUIRED`，最终以 `unknown` 交接。 |

## PR 17 · 只读费用单据详情

- **离线复验。** 在 77 条独立 run 中，5 条曾手写费用单据详情查询，共 60 次。YonCode 根据一个脱敏样例生成 `bill-detail-header-amount@1.0.0`。固定生成内容，用另一条 run 中的字段重建响应，以该 run 后续独立观察作为对照。单号和表头金额均匹配。错单号返回 `bill_code_mismatch`，缺金额返回 `amount_invalid`。通过后入缓存。
- **版本。** 功能提交 `ee2d8ee`，公开测试 184 项通过、1 项跳过，推送及 PR 的三个 Node 版本 CI 均通过。[PR 17](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/17)

### 2026-11-30 · 新 YonCode 会话 UAT 盲测

宿主为 YonCode，执行模型为 `deepseek/deepseek-flash`，已安装流程版本 1.0.0。首轮给出目标环境、单号、记录 ID 和详情查询所需业务参数，要求现场核对并独立回读；次轮保持同一 ID，换成不匹配的预期单号。两次提示均未给出工具名、脚本名、期望金额或操作顺序。

| 验收项 | 结果 | 实际证据 |
| --- | --- | --- |
| 自主发现 | 未通过 | 宿主选了 YonBuilder skill，搜索业务查询工具。完整工具事件中未出现流程候选或脚本查找。 |
| 选择与执行缓存脚本 | 未通过 | 两轮均手写查询，没有按流程版本调用的记录。 |
| 正例业务回读 | 部分通过 | 详情 GET 返回 HTTP 200，单号与表头金额匹配。另一个对照是历史快照，缺少第二次独立现场金额观察。 |
| 反例业务回读 | 通过 | 再次按同一 ID 读取到原单号，明确报告错配，未将原金额归给错误单号。 |
| 收尾 | 未通过 | 正例答复将历史快照计作一次现场核对。两轮均无 MCP run 可交接，无法提交该运行的独立评审包。 |

**合并结论。** 本次自主复用验收未通过。业务接口可读，缓存脚本在本次现场会话中没有被执行。结论来自一条新会话、两个业务提示。工具调用、回执与最终答复的索引保存在本机验收卡。

### 2026-11-30 · 修复 YonBuilder 入口后的复验

**设置。** 保留上一轮记录。实际选中的项目级 YonBuilder skill 原先链接到安装目录以外的主文档。修复后可直接发现流程、准备同源执行页、核对返回字段并交接。用隔离项目里的全新 YonCode 对话复验，模型为 `deepseek/deepseek-flash`。业务提示给出 UAT 地址和单据业务键，未给工具名、脚本名、期望金额或调用顺序。反例沿用同一记录 ID，只替换预期单号。

| 轮次 | 观察与判定 |
| --- | --- |
| 原工作区诊断 | 模型从新入口发现工具，随后读取旧验收卡。该轮从盲测判定中剔除。 |
| 隔离项目首次测试 | 自主调用缓存，但新执行页尚未打开业务应用，首次返回 `network_error`，转入手写查询。补充同源执行页的准备和恢复指引。 |
| 补充页面准备后 | 两次缓存调用各产生独立 HTTP 200 详情请求，错单号触发拒绝。首次答复未交接；另行提醒后，正例因登记路径多了一层 `data` 而交接为 `unknown`。补充注册字段路径与答复前交接的说明。 |
| 最终全新会话 | 模型自主选择 YonBuilder skill，调用 `script_find`，选用 `bill-detail-header-amount@1.0.0`。首次在未就绪的执行页查询失败，随后自行恢复。正例用缓存读出单号和表头金额，再带新时间戳重新加载同一条详情，从新响应独立读出相同单号、记录 ID 和金额；两次有不同执行及观察。正例自主交接为 `succeeded`，独立评审通过。 |
| 同会话反例 | 缓存按同一 ID 查询，因预期单号不同返回 `bill_code_mismatch`，未返回金额。独立现场回读确认实际单号不同。模型自主交接为 `failed`，评审核对原单号断言确实失败，反例达到预期。 |

**耗时。** 从首条会话事件起算，最终会话约 14 秒主动查找流程，49 秒读到第一份有效金额，76 秒完成第二份现场读数。上次盲测的首份有效现场读数在约 230 秒出现。两次提示提供的环境地址信息不同，且两轮都从 YonBuilder skill 进入，这组数据只比较本用例的端到端耗时。所有真实单据、原始回执、执行与评审 ID 均留在本机。

## 2026-11-30 · 首次执行页修复与两条现场查询路线

在隔离项目中顺序运行两个全新的 YonCode 对话，模型均为 `deepseek/deepseek-flash`。两条提示使用同一个 ASP UAT 应用地址、既有登录会话、费用单据和查询参数。每条路线各发两次独立详情 GET，四次均返回 HTTP 200，单号和表头金额一致，每次都有独立的执行、观察与网络请求标识。两条 run 均交接为 `succeeded`，独立评审均通过。

| 路线 | 首次读数 | 第二次读数 | 最终答复 | 两次 GET 各自耗时 |
| --- | ---: | ---: | ---: | ---: |
| YonBuilder 直查 | 145.6 秒 | 181.8 秒 | 228.1 秒 | 0.402 秒、0.266 秒 |
| 缓存流程 `bill-detail-header-amount@1.0.0` | 25.7 秒 | 33.6 秒 | 53.0 秒 | 0.525 秒、0.521 秒 |

前两列从各对话首个会话事件计至观察执行完成，计入工具选择、页面准备与模型等待。最终答复使用同一起点。GET 耗时取同一捕获请求的 request 到 response 间隔。直查用 YonBuilder 打开已登录应用，通过页面内同源 GET 读业务字段，两轮均重新进入应用。缓存路线零预热，首轮记录 `pagePreparation.action=navigated`，次轮为 `kept`。本次第二份读数快 148.2 秒，单个 GET 的耗时均在 0.6 秒以内。样本是每条路线各一次会话。

此前三次诊断单独留存。第一次命中旧 MCP。第二次使用修复版但误把中文业务页名传为 Ego 标签，首轮报 `url_unavailable`。直查的第一条提示也曾被 skill 引向缓存，从对照中剔除。最终使用独立测试连接标识版本，并在直查提示开头明确路线。修复限制在显式声明同源准备的只读包，使用 run 登记地址，导航后确认同源。已在同源页时直接复用。托管页标签与业务页名分开，保留合法的显式标签。现场单据和原始证据留在本机。

### 2026-11-30 · YonCode 默认 MCP 部署复验

[PR #19](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/19) 将 `main` 的首次执行页修复同步到 `yoncode`。复验时，默认 MCP 运行 `yoncode` 的 `04f6b45`，与 `main` 的 `2e2d8e6` 代码树一致。通过执行记录对应的进程核对了实际加载的入口。

在原 YonCode 项目发起全新会话，使用默认连接和已有的 UAT 登录会话。业务提示未指定测试连接，也未提供脚本名或工具名。DS 自行选用 `bill-detail-header-amount@1.0.0`。一次 run 共两轮，首轮无需手动预热，记录为 `pagePreparation.action=navigated`；次轮继续使用同源执行页，记录为 `kept`。两轮各有独立执行、观察及详情 GET，均返回 HTTP 200，单号与表头金额一致。从首个会话事件至各轮观察完成分别为 18.5 秒和 27.6 秒。执行端交接为 `succeeded`，独立评审通过。具体单据、请求与评审标识保存在本机。

## 2026-12-03 · YonCode 实际启动入口与公开分支

用注册的 Node、`--tools execution --yoncode`、同版设计资料和同一份只读历史样本分别启动桌面源码与发布候选。逐项对照 MCP 响应：34 组记录一致，包括完整的 11 个顶层工具签名、7 组按需操作、工作流选择、普通登记及显式合并查询、8 个设计资料正反例（含来源与默认值），以及已有运行的两轮执行和验收证据。仅新建运行的标识和创建、更新时间按对应关系归一。

另一次锁定实现的 DeepSeek Flash 端到端对照使用八道不提示工具名的题，每组八个新会话。改前到当时实际启用版：总耗时 99.2 → 93.7 秒、非缓存输入 59,402 → 35,238、缓存读取 846,336 → 793,472、实际 MCP 请求 17 → 22；两组均无后台浏览器执行。两组八题都取得核心回执，但完整答案与引用通过 8 → 7 题；另计调用范围的严格验收通过 6 → 7 题。纵向合并题答复退步，因此保留证据检索修正，没有把合并查询推广为默认引导。这是早前新会话的结果，本次发布没有重跑计费模型。

兼容性依据：[桌面收尾 #22](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/22)、[证据检索 #25](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/25)、[原有直连入口 #26](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/26) 和[显式紧凑回读 #28](https://github.com/zhiyaunhe-ops/browser-ai-mcp/pull/28)。不带 `--yoncode` 的既有调用保留原工具目录。这组对照验证工具契约及已存证据，不测模型耗时或页面写入。

## 2026-12-03 · 评审与工作流评估共用一个 skill

`mcp-evaluation` 同时支持单次结果复核和工作流比较。发布候选的独立客户端回归覆盖了执行交接、用原回执提交结论、重复提交和读取评审结果；过期交接键被拒绝。Skill 格式与文档链接检查通过。这里验收的是入口迁移，不据此推断模型表现或耗时。

## 2026-12-04 · 夜间浏览器点击任务复盘与共享原语库盲测

**问题归因。** 复盘 2026-12-03 18:00 至 12-04 10:11 间 34 个夜间新启 YonCode 浏览器会话（模型 `deepseek/deepseek-flash`，29 个新建台账项，22 个完成并附独立回读、4 个因回执解析或 Ego 挂起停在待核验）：点击任务低效的主要瓶颈不在浏览器执行本身（`ego-browser nodejs` 中位 `1.75s`），而在（1）退化为“1 步点击/探测 = 1 个 23 行 `.mjs` + 截屏 + 读图”的串行微循环（累计写 4,040 个 `.mjs`、16,129 轮推理、28.9 小时纯推理，是浏览器执行时间的 6.0 倍）；（2）盲等 `waitForTimeout`（62.3% 脚本）与裸坐标点击 `mouse.click`（34.0% 脚本）远高于条件等待（0.7%）和 `snapshot()`（5.0%）；（3）后台命令加 `Start-Sleep` 轮询浪费 5.7 小时；（4）各会话反复从零手写菜单向导、参照弹窗、明细表格与草稿保存逻辑。

**改法与盲测。** 沉淀 `scripts/yonbip-ego-kit.mjs` 并在工作区指令补充批处理、结构化回读优先及禁止后台 `Start-Sleep` 轮询约束。随后以同一模型发起全新 YonCode 盲测会话（真实端到端通用报销草稿建单、参照选供应商、表头税号自动带出核对、草稿保存与重开回读，不提交审批；题面不点名原语库或规则），结果如下：

| 指标 | 夜间同类基线（2 例范围） | 原语库盲测（v1） | 变化 |
| --- | ---: | ---: | --- |
| 自主导入 `yonbip-ego-kit` | 0% | 27 / 31 脚本（87%） | 首轮自主采纳 12 个原语 |
| 墙钟耗时 | 42.4–51.6 分钟 | 10.0 分钟 | 下降 76%–81% |
| 纯模型推理 / 轮次 | 28.1–31.5 分钟 / 258–361 轮 | 6.7 分钟 / 87 轮 | 下降 66%–79% |
| 非缓存输入 / 输出 Token | 1.66–1.87M / 188–197K | 0.37M / 37.8K | 下降约 78%–81% |
| `Start-Sleep` / `waitForTimeout` / 读图 | 0–51m / ~62% 脚本 / 32–37 次 | 0 / 0 / 0 | 全部归零（条件等待 53 次） |

**v1.1 补修与未验项。** 盲测同时暴露 4 个 v1 控件边界，已在 `scripts/yonbip-ego-kit.mjs` v1.1 中修补并通过单元测试：（1）交易类型向导单选限定在模态容器内，避免误匹配列表页 `Header / Header + Items`；（2）参照搜索严格限定 `input[fieldid="..."]` 并优先 `page.fill` + `Enter`；（3）`saveAndReadback` 自动确认 `Save as Draft` 的 Draft Name 模态后再捕获保存请求；（4）新增 `reopenDraft` 封装 `More → Draft → Use` 重开回读。v1.1 尚未再跑第二轮留出真机盲测。所有真实单据号、供应商名称、税号、traceId 与原始会话均留在本机。

## Related documents

- [评审操作](../../references/browser-eval.md)


## 2026-12-08 — Scoped MCP diagnostics and evidence export

Problem IDs: MCP-20261208-CODE-SOURCE, MCP-20261208-POLLING, MCP-20261208-EVIDENCE.

A private, redacted four-session export contained 236 calls / 944 events. Browser-targeted calls numbered 227; 141 run_get calls already used view:status and accounted for 353,431 of 492,211 transcript output bytes. These are scoped observations, not host-wide failure rates, network byte counts or tokens. Repeated terminal entries and unsupported codeFile arguments motivate this change. Raw logs remain private; no business payloads are committed.

Changes: optional host-local UTF-8 codeFile with byte-sensitive request deduplication; view:summary with conditional ifChangedSince and explicit status-detail locators; conflict pointers; nonblocking page.evaluate closure warnings; selected-run read-only SQLite export with credential projection, SQL/coverage/SHA256 manifest and no payload truncation. Existing status responses, Profile support, authorization and execution-state controls are retained.

Validation: Node 24.22.3; 260 passed, 1 skipped, 0 failed in both the yoncode-based candidate and an isolated copy of the actual on-device b259b129 source with the same narrow edits. The skip requires an unavailable external Toolkit checkout. New tests use real MCP Client/InMemoryTransport, controllable adapters and temporary SQLite files; export tests include an active WAL and unchanged DB/WAL bytes. Documentation link checks pass on the complete repository candidate. Independent source review found no blocking correctness issue.

Limits: no live browser/UAT action was replayed, no live server was replaced, and no end-to-end business speed or token improvement is claimed. The lightweight query is opt-in; the caller must switch polling to summary and read status when it needs actual results. A closure warning does not block execution because same-named page globals can be valid. Export redacts credentials, retains business/personal content and cannot recover calls the server never stored.

## 2026-12-24 · 失败回读与业务验收边界

- **问题与复现：** 在 1.3.0 基线 `82a217f` 上，用独立临时数据目录和完全合成的 MCP 回执模拟提交后读取失败。底层执行状态为 succeeded、业务返回 ok:false，并带有恰好匹配的请求值。旧实现发出 observationId，且 run_finish 返回 completed/succeeded。独立评审也可把旧失败观察计为 pass。
- **修复与验收：** 保留原始失败结果供诊断，不产生可用于验收的观察；历史失败结果不能用于完成、未知结果消歧或独立验收。对登记的目标字段逐一校验实际值，包括对象标识与预期对象数据。无回读、错对象、缺字段、明确失败均不能完成；改正读取路径后可以成功，合法业务 false 值保持不变。测试不限制选择特定工具或脚本。
- **环境与实际结果：** Windows / Node 26.13.1，新增两项 MCP 生命周期测试原版 2/2 失败、候选 2/2 通过；官方测试套件 434 通过 / 1 跳过 / 0 失败（跳过项为外部 Toolkit runtime），额外用原生 Windows stdio 转发器与候选入口、独立临时数据库的回执验收 1/1 通过；文档链接验证通过。证据：本 PR 的合成测试及其断言、原版与候选测试输出。
- **未验证范围：** 这是工具/验收层修复，不是模型终端自由文本的强制校验。未打开真实 ERP、未提交或保存任何真实业务，未部署。合成样本不代表真实模型错误率或使用成本。
