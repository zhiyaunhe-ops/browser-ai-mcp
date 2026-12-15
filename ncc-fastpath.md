# 高级版快车道（NC Cloud 底座与期初回读）

面向 YonBIP 高级版 / NC Cloud 环境，通过 `product_tools` 提供免菜单直达、同源加密 `.do` 直通、结构化读页与零选择器期初回读。每次调用内联等待终态返回结果（含 `observationId`），减少盲查 DOM、截图试错和 `run_get` 轮询。

## 第一步：在 `run_begin` 锁定 `domain_tag: "高级版"`

```js
const run = await run_begin({
  domain_tag: "高级版",
  requestId: "hkc-ap-check-1",
  goal: "核对 4317 期初应付单条数与本币合计",
  url: "https://acc.hongkongair.net/nccloud/resources/workbench/public/common/main/index.html",
  criteria: [{ id: "ap-count", path: "total", equals: 299 }]
});
```

`run_begin` 确认 `domain_tag: "高级版"` 后（`/nccloud` 路径或 IP 主机也会自动归入高级版），`product_tools` 直接开放 `ncc_core` 和 `ncc_opening` 两组快车道：

```js
await product_tools({ runId: run.runId, action: "ncc_core" });
await product_tools({ runId: run.runId, action: "ncc_opening" });
```

## 通用底座（`action: "ncc_core"`）

| operation | 作用 | 关键参数 |
| --- | --- | --- |
| `ncc_search_node` | 调 `searchmenuitem.do` 免点菜单搜工作台节点，返回 `appcode`、`pagecode`、菜单名 | `requestId`, `keyword` |
| `ncc_open` | 调 `openapp2.do` 写 `sessionStorage.NCCAPPURL` 并切 `#/ifr?page=`，等待 `#mainiframe` 与 `nc-lightapp-front.ajax` 就绪 | `requestId`, `appcode`（配可选 `pagecode`）或唯一 `keyword` |
| `ncc_ajax` | 通过同源 `nc-lightapp-front.ajax` 直调 `/nccloud/.../*.do`（自动处理加密与认证） | `requestId`, `url`, `data`, `mode`（默认 `"read"`；写接口必须传 `"write"`）, `pick`, `maxChars` |
| `ncc_inspect` | 一次读出当前 `nodeKey`、iframe 路径、可见按钮、查询区、表格表头/总条数/合计行/样本行、弹窗与提示 | `requestId`, `maxRows`, `maxButtons` |

- `ncc_ajax` 在 `mode: "read"` 下会自动拦截明显的写接口（如 `save`/`delete`/`unassign`/`batchassign` 等），要求显式传 `mode: "write"`，确保写入会推进 `lastWriteSequence` 并触发后续独立回读验收。
- 新开空白标签页调用时，若当前页不在 `/nccloud` 下，底座会自动先跳转到 `run_begin` 登记的 NC Cloud URL。

## 期初零选择器回读（`action: "ncc_opening"`）

| operation | 作用 | 关键参数 |
| --- | --- | --- |
| `ncc_gl_opening_totals` | 自动打开总账期初并直调 `/nccloud/gl/voucher/getInit.do`，按末级科目精确到分汇总借贷累计与差额 | `requestId`, `bookId`, `year`, `period`, `currencyId`, `expectedDifference` |
| `ncc_fa_cards_summary` | 分页直调 `/nccloud/fa/facard/querylist.do`（自动避开 `billtype` 空响应陷阱），汇总原值、累计折旧、净值与唯一编码数 | `requestId`, `pkOrg`, `pkAccbook`, `expectedCount`, `expectedOriginSum` |
| `ncc_arap_opening_summary` | 自动免菜单打开期初应付（`ap`）、期初应收（`ar`）或期初付款单（`pay`），自动识别模块、组织、总条数、表头、合计行与样本行 | `requestId`, `side`（`"ap" \| "ar" \| "pay"`）, `expectedOrg`, `expectedCount`, `expectedLocalSum` |

这三个操作均为只读 `observe`，成功后返回的 `observationId` 可直接传给 `run_finish.verification`。

## Related documents

- [MCP 使用指南](README.md)
- [旗舰版配置快车道](config-sync.md)
- [Browser AI 操作入口](skills/browser-ai/SKILL.md)
- [高级版可复用只读流程](procedures/premium-readbacks/SKILL.md)
