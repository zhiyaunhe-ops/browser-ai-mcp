# 给指定应用开放一个 OpenAPI

先核对 UAT 站点、接口登记 ID、应用和业务范围。每次只处理一个 ID，不传 URL 后缀、通配符或 ID 数组。不会批量启用应用、撤销原授权或修改接口定义。

在独立的 browser-ai `run_begin` 任务中运行。旗舰版使用原配置角色，先在工作台核对用户和租户；高级版使用 `domain_tag:"高级版"`，先用 `ncc_session_check` 确认已绑定的 UAT 用户与账套。不要在用户正在编辑的页面进入。高级版使用默认 Browser AI 数据目录内与该站点对应的两份应用目录，查询应用只允许 query 类型。

## 通过 browser-ai MCP 开放单个接口

在上述 run 中直接调 `product_tools`，不传地址、身份、绑定文件或脚本：

```json
{"runId":"<当前 run>","operation":"openapi_release","args":{"application":"<旗舰版授权名称或高级版应用编码>","apiId":"<唯一登记 ID>"}}
```

1. 默认预演。运行中用同一 executionId 调 run_get。若已关联，跳过；若需授权，核对返回的目标及用户授权范围。
2. 返回 grant 后，在同一 run 沿用 application、apiId，添加 `mode:"apply"`、`planExecutionId`（预演 executionId）和唯一 `requestId`。MCP 从预演记录取路径及确认范围，不接受手填 confirm。
3. 返回 publisher_required 时，先在原身份有权访问的发布列表用 `mode:"plan-publish"`、expectedPath、publisherPath 预演。只有返回 publish 才用该预演的 planExecutionId、独立 requestId 和 `mode:"publish"`。授权预演不能用于发布。核实已发布后重新预演应用授权。
4. 保存后用 `mode:"verify"` 独立检查关联，按下文刷新目录。结果不明先回查原执行，不换请求键重试。此功能依赖工作台，不能在限定纯 API 的 run 使用。

## 直接调用脚本预演

将下方代码放到 `browser_run.code`，模块路径用实际安装目录的 file URL。参数放在 `args`。使用原 runId 和 profileId，预演及回读使用 observe，timeoutMs 设为 120000。

```js
const { release } = await import('file:///D:/browser-ai/scripts/openapi-release.mjs');
return release(page, input);
```

高级版参数示例（替换为核过的值）：

```json
{"edition":"advanced","origin":"https://uat.example.org","application":"<应用编码>","apiId":"<接口登记主键>"}
```

旗舰版参数：

```json
{"edition":"flagship","origin":"https://global.yonyoucloud.com","tenantId":"<租户ID>","userId":"<配置用户ID>","application":"<授权名称>","apiId":"<接口ID>"}
```

## 根据 action 继续

- `already_granted`：原应用已关联，跳过。高级版的 published 为 null，表示维护页未提供独立发布状态，不代表已发布。
- `grant`：核对返回的名称、路径和应用。得到本次授权后，保留原参数，添加 `mode:"apply"`、`expectedPath`（返回的 path）及原样的 `confirm`。用 execute 和一个新的唯一 requestId 提交。高级版只允许右侧关联树增加目标一项；旗舰版只勾选登记 ID 和路径均符合的单行。
- `publisher_required`：授权页不能代替发布。由有发布权限的原身份进入发布管理列表。使用 `mode:"plan-publish"`，另传接口路径 expectedPath 和实际列表页面 pathname（publisherPath）。仅支持同源、同一行展示精确 ID、路径、未发布状态和独立发布按钮的控制台。核对后以该步骤独立返回的 confirm 调用 `mode:"publish"`。不会自动确认额外弹窗。若平台预置接口不向租户提供发布动作，应交给平台发布方。发布完成后重新预演授权。
- `verify_required`、超时或中断：先查原 executionId，不重发。检查原页面是否有待确认弹窗。发布后重新打开发布列表并用 plan-publish 核对 already_published；授权后在独立工作台用 `mode:"verify"` 检查 already_granted。核对实际状态再更新本地目录。

旗舰版用 flagship_api_sync、flagship_api_index 刷新。高级版按 ncc-fastpath.md 的应用关联回读流程更新；本脚本不把页面点击或本地登记当成网关授权。

## Related documents

- [Browser AI MCP 使用指南](../README.md)
- [高级版应用关联与目录回读](../ncc-fastpath.md)
