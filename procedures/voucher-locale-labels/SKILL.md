---
{
  "id": "voucher-locale-labels",
  "name": "中英文单据字段标签对照",
  "description": "对照同一单据已打开的中英文页面，按 langid 读可见标签。",
  "version": "1.0.0",
  "editions": [
    "超级版和旗舰版"
  ],
  "productVersion": "YonBIP 费用管理 PC",
  "node": "费用单据",
  "nodes": [],
  "purpose": "observe",
  "match": {
    "nodeIndependent": true,
    "goalGroups": [
      [
        "中英文",
        "双语",
        "两种语言",
        "bilingual"
      ],
      [
        "标签",
        "字段名",
        "文案",
        "label"
      ],
      [
        "对照",
        "对比",
        "核对",
        "比对",
        "compare",
        "verify"
      ]
    ]
  },
  "flow": [
    "定位同一单据的两个页面",
    "读取可见标签",
    "逐语言比对预期文案"
  ],
  "entry": "probe.mjs"
}
---

在同一已确认的测试身份与模板下，用已打开的 en_US 和 zh_CN 单据页做对照；本流程不新开、跳转或修改页面。传实际页标识 `enPage`、`zhPage`，单据 `billnum`、字符串 `id`，以及按页面中实际观察到的 `langid` 编排的 `expected`，例如 `{"<字段语言标识>":{"en_US":"Purpose","zh_CN":"用途"}}`。要求两张单据路由除 locale 外一致；以页面请求语言区分两列，以真正渲染的标签判定文案。

每种语言只有一个可见标签才作比对；没有或有多个匹配均记为未观察到。验收 `matches equals true`。适用于有稳定 label[langid] 的字段，不用 body 文本或翻译资源代替标签，不据此证明实际用户权限或发表缓存根因。

## Related documents

- [只读脚本入口](probe.mjs)
