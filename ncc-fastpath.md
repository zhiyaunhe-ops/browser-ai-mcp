# 高级版：查业务数据、操作网页和核对配置

查单据、客商、组织等业务数据，优先用独立授权的 `ncc_openapi`，不启动浏览器。核对页面和模板、操作配置，走工作台。两种入口共用 run、请求去重和独立回读；不连接业务数据库。

## 第一步：在 `run_begin` 锁定 `domain_tag: "高级版"`

```js
const run = await run_begin({
  domain_tag: "高级版",
  goal: "查一月应付单",
  url: "https://erp.example.test/",
  criteria: []
});
const runId = run.runId;
```

## 直接查业务数据（`ncc_openapi`）

```js
const bills = await product_tools({ runId, operation: "ncc_api_bills", args: {
  kind: "ap", organization: "FIN01", from: "2026-01-01", through: "2026-01-31",
  select: ["billno", "billdate", "money", "pk_currtype_code"]
}});
```

- 应付、付款、应收、收款分别用 `ap`、`pay`、`ar`、`rec`。传财务组织编码，起止日期都包含。小数及超过 JavaScript 安全范围的整数按字符串保留。
- 核对集团供应商用 `ncc_api_partners`，传 `{kind:"supplier", organization:"集团编码", pageIndex:0}`。客户用 `kind:"customer"`。默认只查启用档案，省略组织会包含其他组织。与页面核对前先统一条件。
- 其他数据先用 `ncc_api_find` 传 `keyword`、`module` 或精确 `code`。唯一命中时看 `parameters` 和 `parameterSource`，缺文档不等于没有必填参数。用 `ncc_api_query` 传已授权的 `code` 和请求体 `data`。例：`{code:"00222010", data:{}, select:["code","name"]}` 查财务组织。不要把应用密文、请求头或地址放进参数。
- `limit:0` 只读行数和结构；`select` 支持点路径，`rowsAt` 指向响应内的列表，`groupBy` 按单值字段统计本次响应。`count` 是本次响应行数，`offset` / `limit` 和 `nextOffset` 只控制本次返回的切片。另有服务端分页时看 `pagination`，逐页使用新请求。若 `paginationIgnored:true`，平台分页总数与返回行不符，不可报成零条。
- 目录只表明授权范围。实际查询在 `state:"succeeded"`、`result.ok:true` 时产生 `observationId`。同一请求键返回既有结果；复查需新键或省略。多次核对同一路径（如不同单据的 `count`）用 `run_step` 分别引用各自的观察，已交接结果看 `run_get(view:"status")` 的 `readbacks`。遇到拒绝先核对原应用权限，不自动改用其他身份。

### 绑定独立查询应用（Windows 服务端）

在目标环境的应用管理页单独授权业务只读接口。核对完整路径和实际动作，排除配置、写入及同时更新状态的查询；按接口主键复读已保存的关联。不同动作可能同码，不能只按编码勾选。

1. 使用安装了 `pywin32`、`cryptography` 的 Python 3 和 JDK 11 以上版本。由受信任的本机绑定流程将应用表单中的 `origin, app, dsname, usercode, publicKey, secret` 作为 JSON 经标准输入一次性交给 [凭据提供程序](scripts/ncc-openapi.py) 的 `enroll` 模式，不经命令行参数、日志或 MCP 回执。绑定保存在当前 Windows 用户的凭据管理器；日常查询只需 Python 和 `pywin32`。
2. 由回读结果生成 `<dataDir>/ncc-openapi/<encodeURIComponent(origin)>.json`。保存 `origin`（协议、主机、端口）、`application`（应用编码）、`active:true`、`total` 及 `apis` 数组。每项为唯一 `code`、`name`、`uri`（以 `/nccloud/api/` 开头）、`method:"POST"`，可附 `group` 路径数组和匹配该路径的 `fields`、`fieldSource`。不存令牌或密钥。授权调整后重新核对目录。

### 从菜单进入网页

门户 `/yonbip/` 可能套有 `#forwardFrame`，工作台也可能保留其他页签的隐藏 `#mainiframe`。按回读的 `frames` 定位，不用固定的 iframe 序号。

1. 已绑定 UAT 的站点，用 `ncc_session` 和唯一 `requestId` 进入。由宿主的 `BROWSER_AI_CLI_LOGIN_BINDING.file` 解析 `ASP_BIP_UAT_URL`、`ASP_BIP_TENANT`、`ASP_BIP_UAT_USER`、`ASP_BIP_UAT_PASSWORD`。出现验证、身份不符或登录结果不明时停止提交；只核对状态用 `ncc_session_check`。
2. `ncc_open_menu` 传 `{menu:"供应商-集团",requestId:"menu-1"}`。用 `ncc_inspect` 读取当前 `nodeKey`、`activeTab`、`searchFields` 和表格。
3. `ncc_query` 传 `{nodeKey,fields:{code:"A01"},requestId:"filter-1"}`。使用实际文本筛选键，空串清空。另调 `ncc_inspect` 验证筛选和结果，`visibleRows` 是可见行数，不是总数。
4. 从模板设置菜单进入后，`ncc_template_list` 传 `{nodeKey,application:"客户-集团",requestId:"tree-1"}`。再传选定的 `pagecode` 和新请求键核对模板。集团默认不等于某用户实际命中的模板。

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
