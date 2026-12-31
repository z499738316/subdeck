/**
 * AI 工作台审计显示标签补充表（4.38.0 遗留清尾 D）：
 * - WORKBENCH_ACTION_TONES：23 个既有工作台审计动作的显式 tone 只读表（不靠后缀推断）；
 * - WORKBENCH_DETAIL_LABELS：非结构化 ai.* detail 键中文标签（覆盖后端全部构造键）；
 * - AI_TARGET_TYPE_LABELS：工作台对象类型中文（8 项）。
 * 与 logs-labels.ts 拆分是为了守住文件行数上限；动作中文标签仍在 logs-labels.ts 的
 * AUDIT_ACTION_LABELS 中（派生用例从那里读取）。
 */
import type { ActionTone } from './logs-labels';

/** 23 个既有工作台审计动作的显式 tone（产出十动作另有既有规则/显式映射）。 */
export const WORKBENCH_ACTION_TONES: Readonly<Record<string, ActionTone>> = {
  'ai.trigger.created': 'neutral',
  'ai.trigger.updated': 'neutral',
  'ai.trigger.deleted': 'warn',
  'ai.trigger.enabled': 'neutral',
  'ai.trigger.disabled': 'warn',
  'ai.trigger.fired': 'neutral',
  'ai.trigger.limit_notice': 'warn',
  'ai.trigger.bootstrap_disabled': 'warn',
  'ai.run.started': 'neutral',
  'ai.run.completed': 'neutral',
  'ai.run.failed': 'danger',
  'ai.run.budget_exceeded': 'warn',
  'ai.run.aborted': 'warn',
  'ai.proposal.created': 'neutral',
  'ai.proposal.approved': 'neutral',
  'ai.proposal.executed': 'neutral',
  'ai.proposal.exec_failed': 'danger',
  'ai.proposal.rejected': 'warn',
  'ai.proposal.cancelled': 'neutral',
  'ai.capability.updated': 'neutral',
  'ai.retention.cleaned': 'neutral',
  'ai.config.updated': 'neutral',
  'ai.conversation.deleted': 'warn',
  // Phase 4 批 4：角色预算更新（文案登记，非界面改动）。
  'ai.agent.budget_update': 'neutral',
  // Phase 4 批 5：角色管理三动作与会话导出。
  'ai.agent.created': 'neutral',
  'ai.agent.updated': 'neutral',
  'ai.agent.deleted': 'warn',
  'ai.conversation.exported': 'neutral',
  // Phase 4 批 6：整体确认计划。
  'ai.plan.approved': 'warn',
  // Phase 4 批 7：外部 MCP 工具授权与调用四动作。
  'ai.external_mcp.called': 'neutral',
  'ai.external_mcp.denied': 'warn',
  'ai.external_mcp.rate_limited': 'warn',
  'ai.external_mcp.grant_updated': 'neutral',
};

/** 非结构化 ai.* detail 键中文标签（含与 FIELD_LABELS 同键异义的 budget / events / kind / type）。 */
export const WORKBENCH_DETAIL_LABELS: Readonly<Record<string, string>> = {
  triggerId: '触发器编号',
  name: '名称',
  type: '类型',
  targetEnabled: '目标启用状态',
  changedFields: '改动字段',
  via: '来源',
  proposal: '提案编号',
  reason: '原因',
  eventKey: '事件类型',
  eventObjectTypeId: '事件对象类型编号',
  objectTypeId: '对象编号',
  runId: '运行编号',
  message: '消息',
  disabledCount: '停用条数',
  agentId: '角色编号',
  agentReason: '角色来源',
  model: '模型',
  ip: '来源地址',
  requestId: '请求编号',
  exceeded: '超出项',
  budget: '预算',
  kind: '操作类型',
  risk: '风险等级',
  elevated: '高危',
  targetType: '目标类型',
  tool: '工具',
  proposalRevision: '提案版本',
  status: '状态',
  failureKind: '失败类别',
  actor: '操作者',
  affectedRuns: '关联运行数',
  changed: '变更字段',
  enabled: '启用状态',
  stale: '逾期',
  cancelled: '取消数',
  proposals: '提案数',
  events: '事件数',
  runs: '运行数',
  messages: '消息数',
  conversations: '对话数',
  presetKey: '预设',
  // Phase 4 批 5：角色管理与会话导出 detail 键中文标签（01 §4.9-e，P1）。
  builtin: '内置',
  toolCount: '工具数',
  modelOverrideSet: '覆盖模型',
  budgetKeys: '预算项',
  fields: '修改字段',
  renamedFrom: '原名称',
  messageCount: '消息数',
  bytes: '字节数',
  // Phase 4 批 6：整体确认计划 detail 键。
  stepCount: '步骤数',
  executedCount: '执行数',
  stoppedAtStep: '停于步骤',
  stoppedReason: '停止原因',
  // Phase 4 批 7：外部 MCP 工具 detail 键（01 §4.7 白名单）。
  agentName: '角色名称',
  serverId: '服务器编号',
  serverName: '服务器名称',
  workbenchToolName: '工作台工具名',
  externalToolName: '外部工具名',
  argumentKeys: '参数键名',
  argumentCount: '参数个数',
  argumentBytes: '参数字节',
  resultChars: '结果字符数',
  truncated: '结果截断',
  durationMs: '耗时',
  errorCode: '错误码',
  scope: '限流范围',
  limit: '限流上限',
  retryAfter: '重试等待',
  addedCount: '新增授权',
  removedCount: '移除授权',
  totalCount: '授权总数',
  serverIds: '服务器编号列表',
};

/** 工作台对象类型中文（列表「对象」列与详情「对象」行同用）。 */
export const AI_TARGET_TYPE_LABELS: Readonly<Record<string, string>> = {
  ai_run: '运行',
  ai_proposal: '提案',
  ai_conversation: '对话',
  ai_capability: '能力',
  ai_workbench: 'AI 工作台',
  ai_workbench_trigger: '触发器',
  ai_workbench_output: '产出',
  ai_trigger_scheduler: '自动运行设置',
  // Phase 4 批 4：角色预算动作目标类型。
  ai_agent: '角色',
};
