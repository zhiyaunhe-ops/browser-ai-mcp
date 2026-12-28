# 高级版：分级查找 OpenAPI、办理业务和核对网页配置

查单据或修改业务数据，优先用 `ncc_openapi`。目录按领域、模块、业务对象、动作逐层展开。查询和写入分别绑定应用，不占用浏览器页面。核对页面和模板、操作配置，走工作台。两种入口共用 run、请求去重和独立回读；不连接业务数据库。

## 选高级版站点

已绑定高级版的客户端传 `{goal:"查一月应付单",domain_tag:"高级版"}` 即可。未指定站点和版本时默认旗舰版。用户给定网址时传原地址；若自动识别为高级版，以下调用可省略版本。换版本另建 run。

```js
const run = await run_begin({
  domain_tag: "高级版",
  goal: "查一月应付单",
  url: "https://erp.example.test/",
  criteria: []
});
const runId = run.runId;
```

## 找到应付单的修改接口

只查目录时用空 `criteria`，不执行业务动作。知道业务名称可以跳过逐层查找：

```js
const api = (operation, args = {}) => product_tools({ runId, action: "ncc_openapi", operation, args });
const edits = await api("ncc_api_catalog", { keyword: "应付单", kind: "update" });
```

不确定叫法时，先执行 `api("ncc_api_catalog")`，再把目标项的 `path` 传回，直到 `level` 为 `operation`。例如：

```js
await api("ncc_api_catalog", { path: ["20"] });                    // 财务会计下的模块
await api("ncc_api_catalog", { path: ["20", "2008"] });            // 应付管理下的对象
await api("ncc_api_catalog", { path: ["20", "2008", "200802"] });  // 应付单动作
```

`registered` 是登记数，`available` 是已关联的接口数。`availableOnly:true` 只看可调用项。按 `code` 搜索可能返回多个不同动作，先核对名称和归属，再用唯一 `apiId`。同名接口也不能只取第一条。

```js
const info = await api("ncc_api_describe", { apiId, requiredOnly: true });
// 要看完整子表，用返回的 sections[].section
await api("ncc_api_describe", { apiId, section: "items" });
```

详情返回请求结构、字段、来源和可用入口。用 `offset: nextOffset` 续查。参数来自站点卡片、原生目录或路径一致的文档。`noParameters:true` 是平台明确标为无参数，`example-keys` 只有示例键，`unavailable` 表示缺少可靠说明。目录和文档都不能证明本次业务成功。`operation: null` 表示尚未关联该动作。

### 需要核对平台当前定义时

本站绑定目录接口后，`metadataQueries` 给出可直接调用的实查参数。目录层读分类，单据层按分组主键查动作，详情层按接口主键查请求字段。以下只核对选定的接口，不执行业务操作：

```js
for (const query of info.metadataQueries ?? []) {
  const current = await product_tools({ runId, ...query });
  // 查看 current.result.rows；有 nextOffset 时按相同参数续查
}
```

分类有未挂接、空分组或重复登记时，按主键比对。定义接口返回的子表父键有时与实际表头中的参数主键不匹配，不凭后缀拼接；应回到同路径文档和工作台核实。数据查询可用 `useBoundAccount: true` 填入交换账套。实查目录不会替代应用授权。

## 新增、修改、保存

执行前在 `run_begin` 设好可独立回读的条件，核对组织、目标记录和用户授权。按选定接口的定义组装 `data`，长主键用字符串。修改时从原记录取主键；若有明细，分清表头主键和行主键。传平台所需的原始请求体，不传应用密文、地址、签名或 HTTP 头。

```js
// apiId 来自目录，data 按该接口组装；requestId 对应本次获授权的业务操作
const sent = await api("ncc_api_execute", { apiId, requestId, data });
```

- 只对 `operation: "ncc_api_execute"` 使用这个入口。同一站点的写入键只能用于同一 run 和相同请求。返回 `queued` 或 `running` 时用原 `executionId` 调 `run_get`。
- 交换类接口要求 `ufinterface.account` 时，可省略该字段，在 `data` 同级传 `useBoundAccount: true` 使用绑定账套。按接口要求填写集团编码、单据类型、发送方和表头。平台接受外层报文但 `ufinterface.successful` 为 `N` 时，不能当成写入成功。
- 修改由同一应用新增的计量单位时，使用原发送方，`ufinterface.replace` 填 `"Y"`，`ufinterface.bill.id` 填新增回执的 `result.identifiers[0].bdocid`。这个交换单号和档案主键不同，只填档案编码可能报重复。
- 普通业务单据按 `kind: "submit"`、`"withdraw"` 或 `"delete"` 查提交、收回或删除。保存并提交属于提交；收回并删除属于删除。核对单据当前状态和本次授权，破坏性操作先确认目标。
- `state: "succeeded"` 表示平台接受请求。`identifiers` 只包含可识别的返回键。按业务键或主键另查原记录，核实目标字段，以查询产生的 `observationId` 验收。详情里的 `readback` 是同对象的查询候选，须核对过滤条件。
- `outcome_unknown` 时禁止重发。查原执行，确认已停止后在同一 run 独立回读。若还需下一项不同的写入，用 `resolutions: [{executionId, observationId, note}]` 引用原执行、后续观察和核实结论。无法判定时保持待核实。

## 直接查业务数据（`ncc_openapi`）

只走接口时，在高级版 `goal` 中写清对象和约束，例如「查应付单返回行数，不打开网页」。回执标明 `apiOnly:true` 时，当前 run 只开放 `ncc_openapi`，不匹配网页脚本，也不能启动浏览器。查询回执的 `edition` 是产品版本，`result.code` 是实际接口编码，`result.count` 是本次响应行数。需要另做网页验收时新建 run。

```js
const bills = await product_tools({ runId, operation: "ncc_api_bills", args: {
  kind: "ap", organization: "FIN01", from: "2026-01-01", through: "2026-01-31",
  select: ["billno", "billdate", "money", "pk_currtype_code"]
}});
```

- 应付、付款、应收、收款分别用 `ap`、`pay`、`ar`、`rec`。传财务组织编码，起止日期都包含。小数及超过 JavaScript 安全范围的整数按字符串保留。
- 核对集团供应商用 `ncc_api_partners`，传 `{kind:"supplier", organization:"集团编码", pageIndex:0}`。客户用 `kind:"customer"`。默认只查启用档案，省略组织会包含其他组织。与页面核对前先统一条件。
- 其他查询用 `ncc_api_query` 传 `apiId` 和 `data`。已有的只读调用仍可用 `ncc_api_find` 按 `keyword`、`module` 或精确 `code` 定位，再用只读 `code` 代替 `apiId`。例：`{code:"00222010", data:{}, select:["code","name"]}` 查财务组织。
- `select` 的字段在本次上游响应中只要有一行存在，缺少该路径的行就补 `null`。`missingCounts` 只统计实际返回行中缺少的路径，原有的 `null` 不计入；没有缺失时省略。非空查询结果中整列不存在仍报 `NCC_API_FIELD_NOT_FOUND`，请核对字段名或服务端分页。`groupBy` 仍要求每行都有分组字段。
- `limit:0` 只读行数和结构；`select` 支持点路径，`rowsAt` 指向响应内的列表，`groupBy` 按单值字段统计本次响应。`count` 是本次响应行数，`offset` / `limit` 和 `nextOffset` 只控制本次返回的切片。另有服务端分页时看 `pagination`，逐页使用新请求。若 `paginationIgnored:true`，平台分页总数与返回行不符，不可报成零条。
- 目录只表明授权范围。实际查询在 `state:"succeeded"`、`result.ok:true` 时产生 `observationId`。同一请求键返回既有结果；复查需新键或省略。多次核对同一路径（如不同单据的 `count`）用 `run_step` 分别引用各自的观察，已交接结果看 `run_get(view:"status")` 的 `readbacks`。遇到拒绝先核对原应用权限，不自动改用其他身份。

### 绑定本站应用（Windows 服务端）

在目标环境的应用管理页单独授权业务只读接口。核对完整路径和实际动作，排除配置、写入及同时更新状态的查询；按接口主键复读已保存的关联。不同动作可能同码，不能只按编码勾选。

1. 使用安装了 `pywin32`、`cryptography` 的 Python 3 和 JDK 11 以上版本。由受信任的本机绑定流程将应用表单中的 `origin, app, dsname, usercode, publicKey, secret` 作为 JSON 经标准输入一次性交给 [凭据提供程序](scripts/ncc-openapi.py) 的 `enroll` 模式，不经命令行参数、日志或 MCP 回执。绑定保存在当前 Windows 用户的凭据管理器；日常查询只需 Python 和 `pywin32`。
2. 由回读结果生成 `<dataDir>/ncc-openapi/<encodeURIComponent(origin)>.json`。保存 `origin`（协议、主机、端口）、`application`（应用编码）、`active:true`、`total` 及 `apis` 数组。每项为唯一 `code`、`name`、`uri`（以 `/nccloud/api/` 开头）、`method:"POST"`，可附 `group` 路径数组和匹配该路径的 `fields`、`fieldSource`。不存令牌或密钥。授权调整后重新核对目录。

3. 分级目录和业务操作另建应用，核对实际关联后，在 `<dataDir>/ncc-openapi/catalog/<encodeURIComponent(origin)>/` 安装 `index.json`。写入应用不复用查询应用。索引含 `origin, asOf, application, active, total, apis, granted, grants`。`apis` 来自本站维护页，每条含 `id, code, name, uri, method, group, kind`；`group` 是三个“编码 名称”，`kind` 用目录列出的动作类型。按实际语义标注动作，尤其注意有状态更新的查询和保存并提交。`grants` 只含已回读的操作，逐条匹配主键、编码、名称、方法、类型和路径。将业务应用实际关联的所有记录写入 grants，保留同路径、相同动作类型的不同主键；若同路径的已授权记录声明不同动作类型，目录校验拒绝该歧义，避免错误地将写操作视为查询。两应用重叠时优先用只读应用；仅业务应用关联的查询也可用 ncc_api_query 传 apiId 调用。ncc_api_find 只列独立查询应用，全部已接入接口用 ncc_api_catalog 的 availableOnly:true 查看。
4. 每条接口记录可用 `objectId` 指向平台分组主键；原生目录按 `getAPICategories`、`getApisById`、`getDetailAPIInfo` 分别核对分类、分组内容和单接口定义。有可靠字段说明的条目标注 `fieldSource`，在同目录下的 `parameters/<id>.json` 保存对应 `id, uri, fields` 和可选的 `root, containers, billtype, response`。字段用 `name`、`group`、`type`、布尔值 `required` 和 `description`。只保存定义，不复制请求示例中的业务取值。调整关联后重新核对两套清单。
5. 使用单据交换时，先在同一站点、同一集团的有效交换记录中核对业务账套编码，再把它作为可选的 `exchangeAccount` 写入分级目录索引。令牌使用的数据源名称 `dsname` 可能带环境后缀，不能据此推断账套编码。

### 从菜单进入网页

门户 `/yonbip/` 可能套有 `#forwardFrame`，工作台也可能保留其他页签的隐藏 `#mainiframe`。按回读的 `frames` 定位，不用固定的 iframe 序号。

1. 已绑定 UAT 的站点，用 `ncc_session` 和唯一 `requestId` 进入。由宿主的 `BROWSER_AI_CLI_LOGIN_BINDING.file` 解析 `ASP_BIP_UAT_URL`、`ASP_BIP_TENANT`、`ASP_BIP_UAT_USER`、`ASP_BIP_UAT_PASSWORD`。出现验证、身份不符或登录结果不明时停止提交；只核对状态用 `ncc_session_check`。
2. 按回执的 `nextCall` 打开菜单。`ncc_open_menu` 传 `{menu:"供应商-集团",requestId:"menu-1"}`。用 `ncc_inspect` 读取当前 `nodeKey`、`activeTab` 和 `searchFields`，从 `textFilter:true` 的条件取 `key`。
3. 按 `filterExample` 填本次键和值，例如 `ncc_query` 传 `{nodeKey,fields:{code:"A01"},requestId:"filter-1"}`。空串清空对应条件。另调 `ncc_inspect`，核对 `searchFields`、`total` 和 `tables[].sampleRows`，引用此次回读的 `executionId`。`visibleRows` 只表示当前可见行数。
4. 从模板设置菜单进入后，`ncc_template_list` 传 `{nodeKey,application:"客户-集团",requestId:"tree-1"}`。再传选定的 `pagecode` 和新请求键核对模板。集团默认不等于某用户实际命中的模板。

紧接筛选的回读会返回 `filterReadback`。核对是否仍为同页、筛选字段和总数是否一致；真实命中行仍以 `tables[].sampleRows` 为准。已登记正式验收条件且本轮全部匹配时，`finishExample` 给出可用的观察引用。先核对完整业务要求再交接。

### 在网页核对汇兑损益

接口没有可用的参数说明或返回 HTTP 500 时，可在已授权的查询页面核对。先进入工作台，再按组织本币查询：

```js
const fx = await product_tools({ runId, operation: "ncc_fx_query", args: {
  requestId: "fx-1", side: "ap", view: "summary",
  organization: "FIN01", from: "2026-01-01", through: "2026-01-31"
}});
if (fx.result?.verified) {
  const check = await product_tools({ runId, operation: "ncc_fx_read", args: { executionId: fx.executionId } });
}
```

`side` 选应收 `ar` 或应付 `ap`，`view` 选汇总 `summary` 或明细 `detail`。如已有其他组织或附加条件，先核实原页面。没有匹配记录必须有明确查询提示；空白页不代表零条。查询结果标为 `source:"web"`。

## 配置闭环与本机基线（`action: "ncc_config"`）

参考旗舰版 `config_sync` 的「快照定向核对 → 预演 → 账本受控应用 → 独立回读 → 差异门禁」架构，全部只读操作均可省略 `requestId`：

| operation | 作用 | 关键参数 |
| --- | --- | --- |
| `ncc_baseline_read` | **零浏览器**读取本机 `<dataDir>/ncc-baselines/<host>/` 已缓存的工作台菜单、模板元数据（含 `oid`/`queryAreaCode`）、科目辅助核算、系统参数或基础档案 | `kind`（默认 `manifest`）, `scopeKey`, `keyword`, `codes`, `maxAgeMinutes` |
| `ncc_config_snapshot` | 一次活查 `template` / `account_aux` / `sysinit` / `workbench` / `userdef` / `master`。传 `select` 只回目标项的 `ok / different / missing / ambiguous`，同时自动将全量快照落盘到本地基线 | `kind`, 对象范围参数（如 `appcode`+`pagecode` 或 `pkAccchart`）, `select`, `saveBaseline` |
| `ncc_config_preview` | 只读批量预演（最多 50 项）：同对象合并活查一次，校验 `pk_accasoa` 与 `before` 现值，返回 `changed / unchanged / conflict` | `changes` |
| `ncc_config_apply` | 受控批量应用：须显式传 `confirmHost` 与一次性 `requestId`，写前独立复查并写独占账本 `ncc-config-sync/<requestId>.jsonl`；同科目表同辅助项自动合并单次 `SaveQuickAssistAction.do` 提交（`saveRequests: 1`），完成后独立回读并刷新本机基线 | `requestId`, `confirmHost`, `changes` |
| `ncc_baseline_diff` | **零浏览器**对比当前快照与上一版历史快照，传 `allowedKeys` 时校验是否存在越界改动（`outOfScope`） | `kind`, `scopeKey`, `allowedKeys` |

- **本机离线快车道 CLI（`scripts/ncc-local-lane.mjs`）**：无需打开浏览器即可检索本地基线、做越界差异门禁或离线生成批量变更计划：
  ```sh
  node scripts/ncc-local-lane.mjs status --host erp.example.test
  node scripts/ncc-local-lane.mjs lookup --host erp.example.test --kind workbench --query 应收
  node scripts/ncc-local-lane.mjs diff --host erp.example.test --kind account_aux --scope <pkAccchart> --allow 6001010403,6001010404
  node scripts/ncc-local-lane.mjs plan --host erp.example.test --request changes.json --out plan.json
  ```
- **只读主机保护**：可在服务端环境变量 `BROWSER_AI_NCC_READONLY_HOSTS` 填入逗号分隔的只读主机名（如生产站点），`ncc_config_apply` 将在写前直接以 `CONFIG_READONLY_HOST` 拦截。

## 通用底座（`action: "ncc_core"`）

| operation | 作用 | 关键参数 |
| --- | --- | --- |
| `ncc_search_node` | 调 `searchmenuitem.do` 免点菜单搜工作台节点；中英文界面无命中时自动回退 `queryworkbench.do` 与双语常用节点别名 | `keyword`, `limit` |
| `ncc_open` | 调 `openapp2.do` 核对节点，门户通过实际菜单打开，直连工作台使用注册路由。等待活动业务页与 AJAX 就绪 | `appcode`（配可选 `pagecode`）或唯一 `keyword` |
| `ncc_ajax` | 通过同源 `nc-lightapp-front.ajax` 直调 `/nccloud/.../*.do`（自动处理加密与认证，并在会话失效弹窗出现时毫秒级快速失败） | `requestId`, `url`, `data`, `mode`（默认 `"write"`；仅只读白名单接口允许 `"read"`）, `pick`, `maxChars` |
| `ncc_inspect` | 一次读出当前 `nodeKey`、iframe 路径、会话状态、可见按钮、查询区、分体/单表表格与弹窗提示 | `maxRows`, `maxButtons` |

- **严格读写边界**：`ncc_ajax` 默认走 `mode: "write"`（`purpose: "execute"`，推进 `lastWriteSequence` 且不生成 `observationId`）。只有已列入服务端只读白名单的查询 `.do` 接口才允许传 `mode: "read"`。
- 只读操作若省略 `requestId`，服务端自动生成唯一幂等键；若传了唯一归属某分组的 `operation` 但漏传 `action`，服务端自动补齐 `action`。

## 期初零选择器回读（`action: "ncc_opening"`）

| operation | 作用 | 关键参数 |
| --- | --- | --- |
| `ncc_gl_opening_totals` | 自动打开总账期初并直调 `/nccloud/gl/voucher/getInit.do`，按末级科目精确到分汇总借贷累计与差额 | `bookId`, `year`, `period`, `currencyId`, `expectedDifference` |
| `ncc_fa_cards_summary` | 分页直调 `/nccloud/fa/facard/querylist.do`（自动避开 `billtype` 空响应陷阱），汇总原值、累计折旧、净值与唯一编码数 | `pkOrg`, `pkAccbook`, `expectedCount`, `expectedOriginSum` |
| `ncc_arap_opening_summary` | 自动免菜单打开期初应付（`ap`）、期初应收（`ar`）、期初付款单（`pay`）或期初收款单（`rec`），自动适配 NC Cloud 分体 `u-table` 与 React Fiber 直读，解析总条数、表头、合计行与样本行 | `side`（`"ap" \| "ar" \| "pay" \| "rec"`）, `expectedOrg`, `expectedCount`, `expectedLocalSum` |

- **财务完整与失败闭环**：缺失金额字段直接报错（绝不静默当 `0`）；空响应、缺少服务端 `total` 或分页触发 `maxPages` 上限时返回 `complete: false` 与 `ok: false`。

## 基础数据只读直查（`action: "ncc_master"`，免 OpenAPI 密钥）

无需客户单独开通开放平台应用或提供 OpenAPI 密钥，直接复用已登录浏览器会话调用已验证的同源只读 `.do` 接口：

- `ncc_master_query`：通过 `archive` 选择档案类型，支持 `customer`、`supplier`、`bankacc`、`dept_tree`、`dept_card`、`psndoc`、`account`、`accass_items`、`defdoc_list`、`defdoc`、`inoutbusiclass`、`costcenter`。
- 全部只读操作成功后返回的 `observationId` 可直接传给 `run_finish.verification`。

## Related documents

- [MCP 使用指南](README.md)
- [旗舰版配置快车道](config-sync.md)
- [Browser AI 操作入口](skills/browser-ai/SKILL.md)
- [高级版可复用只读流程](procedures/premium-readbacks/SKILL.md)
