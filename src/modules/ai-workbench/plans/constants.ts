/*
 * 跨对象多步编排常量（Phase 4 批 6，01 §4.3 / §4.8）：
 * 计划状态 6 态中文显示、跨步引用槽位白名单（恰 1 条边）、固定错误文案与上限；
 * 纯常量，不 import db/http/环境。
 */
export const PLAN_MIN_STEPS = 2;
export const PLAN_MAX_STEPS = 8;
export const PLAN_ARGS_JSON_MAX = 65536;
export const PLAN_REFS_JSON_MAX = 2048;

export const PLAN_STATUSES = [
  'pending',
  'partial',
  'executing',
  'stopped',
  'completed',
  'cancelled',
] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const PLAN_STATUS_LABELS: Readonly<Record<PlanStatus, string>> = Object.freeze({
  pending: '待确认',
  partial: '进行到第 {n} 步',
  executing: '执行中',
  stopped: '停于第 {n} 步',
  completed: '完成',
  cancelled: '取消',
});

/** 跨步引用白名单（本批恰 1 条边）：槽位键按「工具名 + 点分路径」逐字相等。 */
export interface PlanRefSlot {
  tool: string;
  path: string;
  sources: readonly string[];
}

export const PLAN_REF_SLOTS: readonly PlanRefSlot[] = Object.freeze([
  Object.freeze({
    tool: 'create_output',
    path: 'body.definition.sourceEventId',
    sources: Object.freeze(['create_status_event']),
  }),
]);

export function refSlotOf(toolName: string, path: string): PlanRefSlot | undefined {
  return PLAN_REF_SLOTS.find((slot) => slot.tool === toolName && slot.path === path);
}

export const PLAN_MESSAGES = Object.freeze({
  onlyConversation: '本次运行无法生成计划',
  alreadyExists: '本次运行已生成一个计划',
  stepCount: '计划需 2 到 8 步',
  deleteStep: '计划步骤不能包含删除类操作，请单独确认',
  stepNotAllowed: '该工具不能加入计划，请单独确认',
  stepCapability: '步骤工具未启用或声明已变更',
  stepNotInPolicy: '步骤工具不在当前角色可用范围内',
  stepNotWrite: '计划步骤只能包含写操作',
  runLimit: '单运行提案数量已达上限',
  pendingLimit: '未决提案数量已达上限，请先处理现有提案',
  invalidGoal: '目标需为 1 到 200 字',
  invalidArgs: '步骤参数不是合法的 JSON 对象',
  invalidRefs: '跨步引用声明不合法',
  argsTooLarge: '步骤参数超过长度上限',
  refsTooLarge: '跨步引用声明超过长度上限',
  argsFidelity: '步骤入参含疑似凭据，无法生成计划',
  refDeferred: '本步引用第 {k} 步的结果，执行到本步时才复核最终改动',
  createImpact: '新建对象，暂无引用',
  stepPayloadShape: '步骤入参须包含该工具全部顶层字段',
  runNotFound: '运行不存在',
  planNotFound: '该运行没有计划',
  runActive: '运行结束后才能整体确认',
  notPending: '计划没有待执行的步骤',
  stopped: '计划停在某个步骤，请先处理该步骤或取消剩余步骤',
  stepBlocked: '前序步骤尚未执行完成，请按顺序确认',
  executing: '计划正在执行中，请稍后再试',
  confirmRequired: '需要确认后才能执行',
  targetMissing: '目标对象不存在',
  payloadSanitized: '提案请求体含疑似凭据，脱敏会改变内容',
  precheckFailed: '批准时预检未通过',
});

export const PLAN_FIXED_ERROR_CODES = Object.freeze([
  'plan_not_found',
  'plan_run_active',
  'plan_not_pending',
  'plan_stopped',
  'plan_step_blocked',
  'plan_executing',
] as const);
