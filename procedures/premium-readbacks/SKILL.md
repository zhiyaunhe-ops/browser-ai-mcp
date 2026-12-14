---
{
  "id": "premium-readbacks",
  "name": "高级版工作台和业务回读",
  "description": "用 args.action 选择高级版只读动作：arapOpening 查期初应收/应付单、openingTotals 查总账期初、workbench 定位节点、bankAccounts 核对账户及子户、masterRecords 核对客商、runtimeFields 核对模板运行页、importReadback 验收导入。",
  "version": "1.1.0",
  "editions": ["高级版"],
  "productVersion": "YonBIP 高级版 / NC Cloud",
  "node": "高级版工作台",
  "nodes": [],
  "purpose": "observe",
  "pagePreparation": "same-origin",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      ["工作台", "总账期初", "期初应收", "期初应付", "应收期初", "应付期初", "AR/AP 期初", "ARAP 期初", "银行账户", "银行子户", "客商档案", "客户-集团", "供应商-集团", "模板运行页", "制单页", "导入结果", "导入验收"],
      ["定位", "回读", "核对", "核查", "复核", "查询", "验收", "查"]
    ]
  },
  "flow": ["确认高级版目标页", "读取生效上下文和业务结果", "按目标值逐项核对"],
  "entry": "probe.mjs"
}
---

在已登录的 YonBIP 高级版 NC Cloud 页面运行。MCP 在 `run_begin` 登记 `domain_tag: "高级版"`，例如目标写「总账期初借贷累计核对」。用返回的 `invoke.script` 执行 `browser_run`，目的为 `observe`，下表输入放在 `args`。

| 要核对的事 | `action` 和额外输入 | 怎么判断 |
| --- | --- | --- |
| 定位工作台节点 | `workbench`：`nodeKey`、节点内唯一的 CSS `marker`。首次还没注册时传工作台上的准确 `menuTitle`。 | 等目标路由和同源业务 iframe 就绪，不按菜单结果序号选。 |
| 总账期初借贷累计 | `openingTotals`：`bookId`、`year`、`period`、`currencyId`，可传 `expectedDifference`（默认 0）。 | 返回 `leaves`、`debit`、`credit`、`amountDiff`。只汇总末级科目的账簿本币累计，空结果或无效金额报错。 |
| 应收／应付期初单据 | `arapOpening`：`side: "ar"` 或 `"ap"`、`table`（列映射含 `code`、`currency`、`localAmount`）。应收和应付各跑一次。 | 分别返回在库单据数和组织本币金额合计，保留负数，不把多币种原币相加。 |
| 启用银行账户数 | `bankAccounts`：`table`、`expectedCount`；在 `table.checks` 核对组织和启用筛选。 | 用查询总数，另返回首屏可见行数。 |
| 银行账户的币种子户 | `bankAccounts`：`table`、`subaccounts: [{accountCode,currency}]`；列映射含 `accountCode`、`currency`、`subaccountCode`。 | 每个账户编码加币种必须唯一命中，并回读子户编码。 |
| 集团客户或供应商档案 | `masterRecords`：`table`、`expectedNames`；列映射含 `code` 和 `name`，客户和供应商分开跑。 | 精确匹配名称，逐个返回命中记录。零条和多条分别保留。 |
| 组织模板是否在实际制单页生效 | `runtimeFields`：实际运行页 `nodeKey`、标识制单页面与组织的 `checks`、待核的 `fields`。 | 在真实运行页读取唯一可见字段。查可编辑性时对输入控件传 `editable: true`，不使用模板预览。 |
| 已执行导入的作业验收 | `importReadback`：`expectedJobId`、原作业回执 `job: {id,status,succeeded,failed}`、源表预期 `expectedCodes`、目标列表 `table`（列映射含 `code`）。 | 作业必须是 `completed`，成功数与清单一致、失败数为 0；目标列表再次读取时每个编码必须唯一存在。回执由调用方从作业记录取得，脚本只独立回读目标列表。 |

`table` 读取已完成查询的当前列表。传 `rowSelector`、显示查询总数的 `totalSelector`、按行定位的 `columns`，以及检查当前节点和已生效筛选的 `checks: [{selector, equals}]`。节点使用非标准内嵌框时，可传唯一的 `frameSelector`。

要判断缺失或重复，先缩小查询范围，让结果完整显示；行数少于总数会返回 `incomplete_rows`。字段检查也用 `{selector,equals}`；空字符串和不存在是两种结果。

查应收／应付期初时，`table.checks` 要确认当前是期初单据节点、目标财务组织和已生效的日期或期间口径；`totalSelector` 必须来自完成查询后的结果。普通应收／应付、收款／付款与总账期初都不能代替这一步。

导入更新已有记录时，传 `expectedRows`（例如 `{"A1":{"currency":"HKD","amount":"1,000.00"}}`），并在 `table.columns` 映射这些列。这样会比对更新后的值，而不是凭编码已存在通过验收。

Ego Lite 从同一 checkout 导入，不需要另写一份业务脚本：

```js
import { probe } from './procedures/premium-readbacks/probe.mjs';

const result = await probe({
  page,
  input: {
    action: 'openingTotals',
    bookId: '已确认的账簿 ID',
    year: '2026',
    period: '11',
    currencyId: '已确认的币种 ID',
  },
});
```

用既有 Ego Kit 批处理时，把同一组输入填进 `{do: "premiumReadback", ...input}`。MCP 验收时除 `ok` 外，根据业务登记实际差额、结果数量或字段值；复核导入时同时保留原作业回执。

## Related documents

- [只读脚本入口](probe.mjs)
- [Ego Lite 批处理工具](../../scripts/yonbip-ego-kit.mjs)
