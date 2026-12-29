---
name: browser-ai
description: 用友旗舰版、高级版（NC Cloud）业务 MCP：用 product_query 查操作目录；用 run_begin 开始实际查单、修改和验收。
---

# Browser AI

## 先按站点选择版本

已绑定用友站点时，`run_begin` 只传 `{"goal":"任务目标"}` 即用旗舰版。明确要高级版时加 `domain_tag:"高级版"`。用户给了网址就原样传 `url`，由站点分流，不猜地址。一个 run 只用一个版本，比较两版分别登记。

`yonyoucloud.com`、`yonyoucloud.cn` 及其子域归旗舰版，IP、`/nccloud` 和高级版门户归高级版。未识别的普通网页直接用 `browser_run.web`；使用产品目录时再传已确认的 `domain_tag`。 旗舰版和超级版共用 `超级版和旗舰版`，YonBuilder 单独填 `YonBuilder`。不要把项目名和环境名拼进版本。

## 查本版工具和业务流程

**旗舰版查授权和取数**：用 `run_begin` 传原始 `goal`、已指定的 `browserRole`，只查路径加 `apiLookup:"catalog"`，只查接口参数加 `apiLookup:"definition"`；取数用 `apiRead:{select:["code","name"],limit:1}`，按编码时加 `where:{code:"实际编码"}`。已知对象全名可加 `formulaUri`，只补唯一记录缺项。按 `candidates` 或 `lookupResult` 答复，只读不用 `run_finish`，不追加验收步骤。

只查工具入口用 `product_query({goal:"通用申请单"})`。已知分组可传 `action:"workbench"`，已知操作可传 `operation:"asp_workbench_query_general_applications"`。从 `operations` 读取参数、从 `example` 取只读示例。这项查询没有运行编号，不执行操作或验证页面现状。查设计资料可直接用纯查询入口的 `yonbuilder_design_knowledge`。

在 `query-direct` 配置中，目录工具是按业务命名的 `lookup_*` 和 `search`。例如 `lookup_workbench({})` 或 `search({query:"通用申请单"})`，操作的参数分为 `required` 与 `optional`。

新任务的 `run_begin` 已包含流程和经验，不必先调 `memory_search`。单独查经验时，已绑定站点可只传 `goal`；用户提供了网址就传原 `url`。

1. **先看 `editionRoute`。** 用本次 `runId` 调 `product_tools`。只看分组传 `{runId,action}`；已知操作传 `{runId,operation,args}`，参数全放进 `args`。查数和网页筛选省略 `criteria`。有 `start` 或 `nextCall` 时按回执替换占位值；筛选后另读当前条件、总条数和行样本，用回读 `executionId` 标明证据。 正式验收才传 `criteria`，例如 `[{"id":"rows","path":"total","equals":3}]`。回读符合要求且返回了 `finishExample` 时，可用其中的观察引用交接。
2. **旗舰版 / 超级版：** 查数按 `editionRoute.start` 办理。`flagship_api_catalog` 用对象和动作搜索（如“客户详情”），`flagship_api_describe` 可带 `apiIds` 和 `responseFields` 比较字段。查单条明细已知对象和唯一键时，`flagship_api_query` 用 `select` 加 `formulaFallback:{uri,key,value}` 只补未返回的同名字段。合看 `rows` 和 `formula.results`，证据齐了就答；权限失败停止。批量配置优先用 [配置快车道](../../config-sync.md)（`product_tools(action:"config_sync")`），其余按动作选 `fields`、`metadata`、`designer`、`page`、`rule` 或 `cli`。
3. **高级版：** 查询和已获授权的修改按本次 OpenAPI 目录办理。只查接口用业务对象名定位动作，再按 `apiId` 查定义；只看主键和必填项传 `requiredOnly:true`，定义已齐就答复。网页筛选走工作台，按当前页 `filterExample` 传 `nodeKey` 与 `fields`，不能用业务接口代替页面回读。详见[高级版操作](../../ncc-fastpath.md)。
4. **用业务域、对象和动作匹配流程。** 把三者写进 `goal`，例如「供应商管理：查看供应商-集团的导入入口」或「费用管理：核对报销单表头金额」。任务中途换域或换动作，在同一 run 用 `script_find`，将本步业务意图填入 `intent`。只查目录时传 `criteria: []`；实际执行业务时登记独立验收条件。

只查已有验收时，用已有 runId 调用 `run_get(view:"status")` 取回观察与最终引用；不传 view 仍返回完整历史。查询设计资料可用 designer 组的 `yonbuilder_design_knowledge`，引用命中项的版本和文档 ID。

## 页面操作与验收

普通网页用 `browser_run.web`，顶层页面只传 `steps`，同源内嵌页加从外到内的 `frames`。填写和点击用 `execute` 与唯一 `requestId`，观察用 `waitFor`。失败先看 `result.failedAt` 和 `trace`。

从工作台查单时，在同一 run 传 `browser_run({runId,purpose:"execute",mdf:{menu:"菜单名",billCode:"单号",headerLabels:["页面标签"]}})`。只查显示用空 criteria。绑定的普通员工可加 `mdf.employee:{name,department,title}` 核对姓名、部门和工作台标题。YonCode 省略 requestId 和 waitMs 时自动等候查单结果，收到 queryReceipt 后按字段和缺口答复，无须另行 run_finish。脚本写入仍须唯一 requestId 和独立回读。

1. 用 `run_begin` 登记目标、URL 和可独立读取的验收条件。有原始会话标识时填入 `sessionSource`。
2. 查看返回的流程与适用条件。匹配的流程可把 `invoke.script` 直接传给 `browser_run`。自定义脚本按当前 ego-browser 的 Page 与 TaskSpace API 编写。
3. 在同一 run 中按顺序执行，用 `run_get` 查看该轮的 `executionId`。定位用友控件时，按页面、表格行和字段缩小范围。核对业务请求时，用 `evidence_query` 读取该轮的 API 记录。
4. 保存后，在单独的 `observe` 轮次重新打开目标记录并读取实际值。写入结果未明时先查原执行和记录现状，再决定下一步。
5. 用 `run_finish` 提交各验收条件的观察引用。执行成功不等于业务成功；顶层 `result.ok:false` 是失败回执，不可充当验收观察。读回必须核对目标对象和所需字段；业务值为 false 时放在实际字段中。读回失败、被拒、缺失或错对象时，最终答复也不能称已保存/完成，可换可用路径重新核实，不重放不明写入。匹配填 `succeeded`，确认不符填 `failed`，部分完成或仍待核验时填 `unknown`。用 `partialHandoff.reason` 区分业务未完成（`business_incomplete`）、操作已完成但缺目标回读（`missing_readback`）、现有回读与预设断言不相容（`criteria_mismatch`）。若业务仍有待办，优先选业务未完成。在 `remaining` 写明具体缺口，已回读的步骤列入 `observedSteps`，每项附本 run 的 `observationId`。

YonCode 启用跨会话续接时，新对话可在上次会话结束后 30 秒内接用原页面。先确认应用和租户，再在 `run_begin` 的 `continueFromRunId` 填写上次交接的 runId，核对当前页面后继续。

Windows 上遇到命名服务连接失败、需要隔离登录态，或升级后 MCP 找不到 ego-browser 时，先查[会话隔离与连接排查](references/browser-workflows.md#windows-会话隔离与连接排查)。命名服务报错不按安装故障处理。

## 分步验收

第一步通过后，用同一 run 的 `run_step` 登记下一步的 intent 和独立验收字段；在 verification 中保存上一步的观察引用。标量用 equals；业务要求至少一条记录时用 `{"id":"history","path":"nodes","check":"nonEmptyArray"}`。每步使用唯一的条件 ID。新步骤只能引用开始后的观察。切换步骤查找流程用 `script_find`；有唯一匹配且声明 requiredArray 的流程会自动登记该数组条件，查看返回的 steps 和 criteria 后执行。可将简报中的 context 原样传回。全部步骤满足后才提交 succeeded；当前步骤缺少回读时交接 unknown，记录待核对的字段。

核对单据详情表头总金额时，按本步意图查找表头金额流程并传入预期单号。

## Related documents

- [复核已交接的运行或比较工作流](../mcp-evaluation/SKILL.md)

- [YonBuilder 页面与业务查询入口](references/yonbuilder.md)

- [页面操作与验收](references/browser-workflows.md)
