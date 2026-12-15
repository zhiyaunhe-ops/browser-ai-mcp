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
await sync("snapshot", {...card, udfOnly: true});
const changes = [{kind: "field", ...card, group, designId, field: "vdef5",
  property: "bShowIt", before: false, value: true}];
await sync("preview", {requestId, changes});
// 复核批次目标及预演结果、保留原值并确认写入授权后执行一次：
await sync("apply", {requestId, changes});
```

- snapshot 读一张 PC 模板。省略 udfOnly 可读所有字段。隐藏不代表未使用；核查历史数据、公式、转换与脚本依赖。通过模板容器顺序或字段预演核对 group 和 designId。
- field 走 group 限定的 CLI 预演和字段保存回读。布尔属性为 bShowIt、bCanModify、bIsNull（false 表示必填）；formula 用字符串。每项有明确前值；解除必填先于隐藏，显示先于设必填。
- udf 走现有 PC 设计器，需使用已核实为同一租户的专用配置浏览器，并将服务端 BROWSER_AI_TARGET_TENANT_ID 设为该租户 ID。CLI 会话不会切换浏览器登录身份。提供 templateId、transactionType、documentName、field、fieldId、fieldScope（header 或 detail，明细另传 detailEntity）。用 changes 指定 caption、visible、formula 或设计器允许的 properties。首次 preview 可传 before: {}，核对结果后将返回的 before 原样带入；写入会重新检查。未开放的属性不能靠 JS 修改底层定义。
- enum 仅创建新档案。传 code、name 和 items 数组，每项含 code 和 name；名称均为 {zh_CN, en_US}。先创建再绑定，分成不同批次。
- script 仅给已有可编辑 billFront 追加代码。传 id、app、version、append 和 saveAndEnable: true。检查合并后的语法并回读完整源码和新版本；不会强制覆盖旧代码。

每批最多 50 项，先全部预演，再按顺序逐项核对和执行，不跨对象回滚。apply 的 requestId 在同一服务数据目录内只能用一次。检查 complete 和 results；conflict 表示写前冲突，needs_verification 或连接中断时，查数据目录 config-sync 下对应的请求日志，再独立读取目标，不能换 ID 重放。配置回读不代替目标角色从业务入口操作、保存及同号重开。

## Related documents

- [安装与会话配置](install.md)
- [MCP 使用指南](README.md)
