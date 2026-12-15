# 高级版快车道（NC Cloud 底座、期初回读与基础数据只读直查）

面向 YonBIP 高级版 / NC Cloud 环境，通过 `product_tools` 提供免菜单直达、同源加密 `.do` 直通、结构化读页、零选择器期初回读与免 OpenAPI 密钥的基础数据只读直查。每次调用内联等待终态返回结果（含 `observationId`），减少盲查 DOM、截图试错和 `run_get` 轮询。

## 第一步：在 `run_begin` 锁定 `domain_tag: "高级版"`

```js
const run = await run_begin({
  domain_tag: "高级版",
  requestId: "ap-opening-check-1",
  goal: "核对目标组织期初应付单条数与本币合计",
  url: "https://erp.example.test/nccloud/resources/workbench/public/common/main/index.html",
  criteria: [{ id: "ap-count", path: "total", equals: 120 }]
});
```

`run_begin` 确认 `domain_tag: "高级版"` 后（IP 主机或 `/nccloud` 路径也会自动归入高级版），`product_tools` 才动态开放 `ncc_core`、`ncc_opening` 和 `ncc_master` 三组快车道：

```js
await product_tools({ runId: run.runId, action: "ncc_core" });
await product_tools({ runId: run.runId, action: "ncc_opening" });
await product_tools({ runId: run.runId, action: "ncc_master" });
```

## 通用底座（`action: "ncc_core"`）

| operation | 作用 | 关键参数 |
| --- | --- | --- |
| `ncc_search_node` | 调 `searchmenuitem.do` 免点菜单搜工作台节点，返回 `appcode`、`pagecode`、菜单名 | `requestId`, `keyword` |
| `ncc_open` | 调 `openapp2.do` 写 `sessionStorage.NCCAPPURL` 并切 `#/ifr?page=`，等待 `#mainiframe` 与 `nc-lightapp-front.ajax` 就绪 | `requestId`, `appcode`（配可选 `pagecode`）或唯一 `keyword` |
| `ncc_ajax` | 通过同源 `nc-lightapp-front.ajax` 直调 `/nccloud/.../*.do`（自动处理加密与认证） | `requestId`, `url`, `data`, `mode`（默认 `"write"`；仅只读白名单接口允许 `"read"`）, `pick`, `maxChars` |
| `ncc_inspect` | 一次读出当前 `nodeKey`、iframe 路径、可见按钮、查询区、表格表头/总条数/合计行/样本行、弹窗与提示 | `requestId`, `maxRows`, `maxButtons` |

- **严格读写边界**：`ncc_ajax` 默认走 `mode: "write"`（`purpose: "execute"`，推进 `lastWriteSequence` 且不生成 `observationId`）。只有已列入服务端只读白名单的查询 `.do` 接口才允许传 `mode: "read"`，避免未核实接口悄悄修改数据却被当作只读观察。
- 新开空白标签页调用时，若当前页不在 `/nccloud` 下，底座会自动先跳转到 `run_begin` 登记的 NC Cloud URL。

## 期初零选择器回读（`action: "ncc_opening"`）

| operation | 作用 | 关键参数 |
| --- | --- | --- |
| `ncc_gl_opening_totals` | 自动打开总账期初并直调 `/nccloud/gl/voucher/getInit.do`，按末级科目精确到分汇总借贷累计与差额 | `requestId`, `bookId`, `year`, `period`, `currencyId`, `expectedDifference` |
| `ncc_fa_cards_summary` | 分页直调 `/nccloud/fa/facard/querylist.do`（自动避开 `billtype` 空响应陷阱），汇总原值、累计折旧、净值与唯一编码数 | `requestId`, `pkOrg`, `pkAccbook`, `expectedCount`, `expectedOriginSum` |
| `ncc_arap_opening_summary` | 自动免菜单打开期初应付（`ap`）、期初应收（`ar`）或期初付款单（`pay`），自动识别模块、组织、总条数、表头、合计行与样本行 | `requestId`, `side`（`"ap" \| "ar" \| "pay"`）, `expectedOrg`, `expectedCount`, `expectedLocalSum` |

- **财务完整与失败闭环**：缺失金额字段直接报错（绝不静默当 `0`）；空响应、缺少服务端 `total` 或分页触发 `maxPages` 上限时返回 `complete: false` 与 `ok: false`，绝不误报验收通过。

## 基础数据只读直查（`action: "ncc_master"`，免 OpenAPI 密钥）

无需客户单独开通开放平台应用或提供 OpenAPI 密钥，直接复用已登录浏览器会话调用已验证的同源只读 `.do` 接口：

- `ncc_master_query`：通过 `archive` 选择档案类型，支持 `customer`、`supplier`、`bankacc`、`dept_tree`、`dept_card`、`psndoc`、`account`、`accass_items`、`defdoc_list`、`defdoc`、`inoutbusiclass`、`costcenter`。
- 自动处理卡片权限上下文（按需 `ncc_open` 对应卡片 iframe）、大页分页完整度检查（缺 `total` 或超页上限必报 `complete: false`）、银行类别/开户行 `display` 提取、会计科目 `pk_accasoa`/`pk_account` 分列、以及 `defdoc_list` 平铺分页参数。
- 全部只读操作成功后返回的 `observationId` 可直接传给 `run_finish.verification`。

## Related documents

- [MCP 使用指南](README.md)
- [旗舰版配置快车道](config-sync.md)
- [Browser AI 操作入口](skills/browser-ai/SKILL.md)
- [高级版可复用只读流程](procedures/premium-readbacks/SKILL.md)
