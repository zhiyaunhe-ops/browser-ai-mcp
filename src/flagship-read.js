'use strict';

const fs = require('node:fs');
const { apiScope } = require('./flagship-openapi');

// Match business objects, not arbitrary occurrences of "query" in a design task.
const objects = [
  ['客户', 'Customer'], ['供应商', 'Supplier'], ['员工', 'Employee'], ['部门', 'Department'],
  ['物料', 'Material'], ['销售订单', 'Sales Order'], ['采购订单', 'Purchase Order'],
  ['应收单', 'Receivable Bill'], ['应付单', 'Payable Bill'], ['付款单', 'Payment Bill'], ['收款单', 'Receipt Bill'],
  ['差旅报销单', 'Travel Expense Bill'], ['费用报销单', 'Expense Bill'],
  ['借款单', 'Loan Bill'], ['还款单', 'Return Bill']
];

function readIntent(goal) {
  const intent = goal.replace(/配置账号/g, '');
  if (!/查|找|搜|列出|取数|读取|获取|有没有|多少|\b(find|list|search|lookup|get|query)\b/i.test(intent)) return;
  if (/页面|网页|浏览器|工作台|菜单|验收|登录|权限|配置|模板|设计|审批|规则|联动|公式|元数据|快照|入口|目录|接口定义|参数|必填|预演|\b(page|screen)\b/i.test(intent)) return;
  if (/新增|新建|创建|修改|更新|保存|写入|删除|提交|启用|停用|发布|导入|同步|生成|\b(create|change|update|delete|save|submit)\b/i.test(intent)) return;
  const matches = objects.filter(([name, keyword]) => {
    const text = keyword === 'Expense Bill' ? intent.replace(/\btravel expense bills?\b/ig, '') : intent;
    return text.includes(name) || new RegExp('\\b' + keyword + 's?\\b', 'i').test(text);
  });
  if (matches.length !== 1) return;
  const [name, keyword] = matches[0];
  const partner = name === '客户' || name === '供应商';
  const bankInfo = partner && /银行|开户行|银行卡|\bbank(?:ing)?\b/i.test(intent);
  if (bankInfo && /(?:没有|无|未|缺|不含|为空|空白)|\b(without|missing|no)\b/i.test(intent)) return;
  return { name, keyword, bankInfo, one: /一[个条家位笔张]|(?<!\d)1[个条家位笔张]|\b(one|a|an)\b/i.test(intent) };
}

function candidates(items, target) {
  const noun = target.keyword.replaceAll(' ', '');
  const listPath = new RegExp('/' + noun + 's?/(?:list|page)$', 'i');
  const list = new RegExp('^(?:查询|query|get|search)?(?:' + target.name + '|' + noun +
    ')(?:档案|基本信息|资料|信息|archive|masterdata|information|info)?(?:分页列表|分页|列表|list|page|pagination)(?:查询|query|search)?$', 'i');
  return items.flatMap(({ apiId, name, deprecated, contract, grants }) => {
    if (deprecated || !contract?.published || contract.kind !== 'query' || contract.path.includes('{')) return [];
    const title = (contract.name || name).replace(/[\s_-]/g, '');
    if (!list.test(title) && !listPath.test(contract.path)) return [];
    return grants.filter(g => g.published && !g.discarded && g.path === contract.path)
      .map(({ application }) => ({ apiId, name, application, method: contract.method, path: contract.path }));
  });
}

function readRoute(run, target, service) {
  const scope = service && apiScope(service, run);
  const catalog = scope && fs.existsSync(scope.file) ? JSON.parse(fs.readFileSync(scope.file, 'utf8')) : null;
  const { keyword, name, bankInfo, one } = target;
  const call = (operation, args) => ({ tool: 'product_tools', arguments: { runId: run.runId, operation, args } });
  const matches = catalog?.summary.index ? candidates(catalog.items, target) : [];
  const query = { data: { pageIndex: 1, pageSize: 100 }, select: ['code', 'name'],
    ...(bankInfo ? { bankInfo: true } : {}), limit: one ? 1 : 10 };
  const route = { action: 'flagship_openapi', object: name, keyword,
    order: ['flagship_api_query', 'flagship_formula_query', 'browser_run'],
    guidance: '同页字段合并到 select；多页用 flagship_api_batch。仅在接口不覆盖且已知对象和键时用公式，最后才按需查页面。身份或授权失败就停止。',
    formulaExample: { operation: 'flagship_formula_query',
      args: { uri: '<对象全名>', key: 'id', value: '<已知主键>', fields: ['code', 'name'] } },
    ...(bankInfo ? { filter: 'bankInfo 在返回页内按非空银行名称或账号筛选，先筛选再限行。未返回银行字段或本页未命中，均不能判定全库没有。' } : {}) };
  if (matches.length === 1) {
    const [api] = matches;
    return { ...route, api, next: '用 start 查首批记录；按目标补充业务条件和 select。继续取数递增 data.pageIndex，offset 只在当前页内生效。',
      start: call('flagship_api_query', { apiId: api.apiId, application: api.application, ...query }) };
  }
  route.example = { operation: 'flagship_api_query', args: { apiId: '<已授权的' + name + '列表查询 ID>', ...query } };
  if (!scope) {
    return { ...route, requires: 'browserRole', next: '查询' + name + '档案需用已获授权的 browserRole 登记。未指定身份，不读取账号目录。' };
  }
  if (!catalog || !catalog.summary.index) {
    return { ...route, start: call(catalog ? 'flagship_api_index' : 'flagship_api_sync', {}),
      next: '当前身份尚无完整索引。先同步授权再建立索引，随后按对象查已发布的查询接口。' };
  }
  if (matches.length) return { ...route, candidates: matches.slice(0, 10),
    next: '多个接口或应用匹配。选用已确认的 apiId 和 application，不自动换应用。' };
  return { ...route, start: call('flagship_api_catalog', { keyword, kind: 'query', published: true, granted: true }),
    next: '未唯一定位标准列表。核对已授权的同对象查询，必要时按 apiId 查 flagship_api_describe。' };
}

module.exports = { readIntent, readRoute };
