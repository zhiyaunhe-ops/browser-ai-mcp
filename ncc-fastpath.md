# 高级版快车道（NC Cloud 配置闭环、本地基线、期初回读与基础数据直查）

面向 YonBIP 高级版 / NC Cloud 环境，通过 `product_tools` 提供配置快照与受控批量应用（`ncc_config`）、本机离线基线直查与差异门禁、免菜单直达、同源加密 `.do` 直通、分体表格/React Fiber 结构化读页、期初回读与免 OpenAPI 密钥的基础数据直查。每次调用内联等待终态返回结果（含 `observationId`），减少盲查 DOM、截图试错与轮询。

## 第一步：在 `run_begin` 锁定 `domain_tag: "高级版"`

```js
const run = await run_begin({
  domain_tag: "高级版",
  requestId: "ncc-config-check-1",
  goal: "核对目标科目表的辅助核算并刷新本地基线",
  url: "https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html",
  criteria: [{ id: "aux-ok", path: "ok", equals: true }]
});
```

`run_begin` 确认 `domain_tag: "高级版"` 后（IP 主机或 `/nccloud` 路径也会自动归入高级版），`product_tools` 开放四组高级版快车道：

```js
await product_tools({ runId: run.runId, action: "ncc_config" });
await product_tools({ runId: run.runId, action: "ncc_core" });
await product_tools({ runId: run.runId, action: "ncc_opening" });
await product_tools({ runId: run.runId, action: "ncc_master" });
```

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
| `ncc_open` | 调 `openapp2.do` 写 `sessionStorage.NCCAPPURL` 并切 `#/ifr?page=`，等待 `#mainiframe` 与 `nc-lightapp-front.ajax` 就绪；支持根域 URL 自动进入工作台并在会话过期/SSO 跳转时快速返回 `NCC_SESSION_EXPIRED` | `appcode`（配可选 `pagecode`）或唯一 `keyword` |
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
