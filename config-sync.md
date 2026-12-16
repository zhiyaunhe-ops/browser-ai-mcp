# 在 product_tools 里预演并应用配置

在已授权的配置会话中，用 run_begin 登记站点和产品版本。先查询当前安装的契约：

```js
product_tools({runId, action: "config_sync"})
```

以下示例中的变量来自已核实的会话和模板。显式提供 targetTenantId 和 sessionId。按模板、实体和容器区分同名字段。

```js
const sync = (operation, args) => product_tools({runId, action: "config_sync",
  operation, args: {targetTenantId, sessionId, ...args}});
const card = {microservice, bill, template};
// 同一实体一次核对多个字段。expected 省略时只读取，差异不触发写入。
const result = await sync("snapshot", {...card, select: {
  dataSource, fields: ["vdef1", "vdef5"], expected: {visible: false, required: false}
}});
// fields 按输入顺序返回 ok / different / missing / ambiguous。只代表设计态，不替代员工验收。
await sync("snapshot", {...card, udfOnly: true});
const changes = [{kind: "field", ...card, group, designId, field: "vdef5",
  property: "bShowIt", before: false, value: true}];
await sync("preview", {requestId, changes});
// 复核批次目标及预演结果、保留原值并确认写入授权后执行一次：
await sync("apply", {requestId, changes});
```

- snapshot 读一张 PC 模板。省略 udfOnly 可读所有字段。隐藏不代表未使用；核查历史数据、公式、转换与脚本依赖。通过模板容器顺序或字段预演核对 group 和 designId。
- field 同一模板中有多个布尔属性的前值已等于目标值时，自动合并读取容器并逐项核对字段和设计 ID。apply 独立复查，每次写入后丢弃此前的合并读取结果。实际变更仍走 group 限定的 CLI 预演和字段保存回读。布尔属性为 bShowIt、bCanModify、bIsNull（false 表示必填）；formula 用字符串。每项有明确前值；解除必填先于隐藏，显示先于设必填。
- udf 走现有 PC 设计器，需使用已核实为同一租户的专用配置浏览器，并将服务端 BROWSER_AI_TARGET_TENANT_ID 设为该租户 ID。CLI 会话不会切换浏览器登录身份。提供 templateId、transactionType、documentName、field、fieldId、fieldScope（header 或 detail，明细另传 detailEntity）。用 changes 指定 caption、visible、formula 或设计器允许的 properties。首次 preview 可传 before: {}，核对结果后将返回的 before 原样带入；写入会重新检查。未开放的属性不能靠 JS 修改底层定义。
- enum 仅创建新档案。传 code、name 和 items 数组，每项含 code 和 name；名称均为 {zh_CN, en_US}。先创建再绑定，分成不同批次。
- script 仅给已有可编辑 billFront 追加代码。传 id、app、version、append 和 saveAndEnable: true。检查合并后的语法并回读完整源码和新版本；不会强制覆盖旧代码。

同一张 PC 模板、同一容器的纯 bShowIt 批次，至少两个控件需要修改时，支持批量能力的 CLI 会按同一版模板核对所有控件，只提交一次 uiData，然后重新读取全部目标。无需改变调用参数。成功回执 saveRequests 为 1，逐项结果仍按输入顺序返回。提交或回读不确定时整批停下核实，不拆单重试。

部署便携版 CLI 时，从 MCP 仓库执行 `node scripts/patch-cli-visibility-batch.js <已安装的 bip-cli.js 路径>`。补丁复用原命令的控件解析与保存逻辑，保留 .before-visibility-batch 备份。升级 CLI 后需重新检查适配；未提供批量能力的版本仍走原流程。

每批最多 50 项。其他纯字段批次每次最多并行 4 项只读预演，混合批次仍串行。非合并批次全部预演通过后按输入顺序逐项复查、保存和独立回读，不跨对象回滚。apply 的 requestId 在同一服务数据目录内只能用一次。检查 complete 和 results；conflict 表示写前冲突，needs_verification 或连接中断时，查数据目录 config-sync 下对应的请求日志，再独立读取目标，不能换 ID 重放。配置回读不代替目标角色从业务入口操作、保存及同号重开。

## Related documents

- [安装与会话配置](install.md)
- [MCP 使用指南](README.md)
