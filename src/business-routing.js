'use strict';

// CLI discovery is read-only. The host acts only after resolving the target and authorization.
const specialties = {
  workflow: {
    match: /审批流|逐级审批|审批节点|审批人|加签|转.{0,8}审批|审批.{0,8}预测|预测.{0,8}审批|submit-predict/i,
    scope: '配置审批路径、参与人和条件分支。',
    instructions: '先读取目标业务对象及已有流程，确认触发条件、审批人、分支和退回规则。草稿与发布分开确认；按已保存版本复核节点、顺序和审批人。',
    command: ['workflow'],
    discovery: { action: 'workflow', operation: 'yonbuilder_workflow', args: { script: 'draft-preview', argv: ['--mapping-help'] } }
  },
  businessflow: {
    match: /自动推单|推单规则|回写.{0,10}(?:单据|来源单|上游单)|(?:来源单|目标单|下游单).{0,14}回写|自动生成.{0,6}(?:下游单|目标单)/,
    scope: '自建应用的自动推单和回写，不含独立转换、联查和拉单。',
    instructions: '核对来源与目标业务对象、触发时机和关联键；逐项核对字段映射。确认配置后分别回读规则及来源、目标两端的结果。',
    command: ['businessflow']
  },
  formula: {
    match: /生成.{0,6}公式|校验.{0,6}公式|计算公式|自动计算|(?:金额|数量|单价)\s*[=＝]/,
    scope: '生成并校验计算表达式；已有公式的绑定或清除由页面设计器处理。',
    instructions: '核对字段类型、主子表层级和空值语义。先解析、校验表达式，再用已知输入核对结果。仅生成公式时不改模板。',
    command: ['formula', 'validate']
  },
  frontend: {
    match: /标红|即时提示|页面.{0,8}(?:提示|联动|校验)|动态.{0,4}(?:显隐|必填|只读)|参照过滤|按钮.{0,6}(?:提示|刷新)/,
    scope: '当前页面上的交互、联动和即时反馈。',
    instructions: '定位目标页面、控件及触发事件；查已有脚本和绑定。按业务条件分别检查触发和不触发时的页面表现。跨单据查询或落库交给后端。',
    command: ['yonbuilder', 'script', 'mdf-bind']
  },
  backend: {
    match: /跨(?:单据|实体|领域)|(?:服务端|后端).{0,8}(?:校验|动作|脚本)|所有入口.{0,10}(?:阻止|禁止|校验)|(?:接口|导入).{0,10}(?:拒绝|阻止)保存/,
    scope: '跨单据取数、服务端更新和对所有入口生效的一致性校验。',
    instructions: '核对实体、动作和已有规则链。先验证服务端判断，再核对业务对象的持久化结果。若页面也需即时反馈，另走前端步骤。',
    command: ['yonbuilder', 'script', 'chain-list']
  }
};

function specialistBrief(key, yoncode = false) {
  const { scope, instructions, command, discovery } = specialties[key];
  return { specialty: key, scope, instructions, ...(discovery && !yoncode ? { productOperation: discovery } : {
    cliDiscovery: { entry: 'bip-cli', argv: [...command, '--help'] },
    productOperation: { action: 'cli', operation: 'yonbuilder_cli', args: { entry: 'bip-cli', argv: [...command, '--help'] } }
  }) };
}

function routeIntent(intent, yoncode = false) {
  const routes = Object.keys(specialties).filter(key => specialties[key].match.test(intent)).map(key => specialistBrief(key, yoncode));
  const workflow = routes.find(r => r.specialty === 'workflow');
  if (workflow && /审批预测|预测.{0,8}审批|审批.{0,8}预测|submit-predict/i.test(intent)) {
    workflow.productOperation = { action: 'workflow', operation: 'workflow_bill_predict' };
    workflow.instructions = '通过 product_tools 查询 workflow 入参并调用 workflow_bill_predict。不要提交审批。';
    delete workflow.cliDiscovery;
  }
  return routes.length ? { routes, guidance: yoncode ? '把 productOperation 和本次 runId 传给 product_tools。CLI 帮助参数也由 MCP 执行，不是 Shell 命令。' :
    '按本步业务结果采用适用步骤。给出的发现调用只读，不代表已授权修改或发布。' } : {};
}

module.exports = { specialties, specialistBrief, routeIntent };
