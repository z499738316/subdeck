/*
 * 预算写提案域共享文案与名称清洗（Phase 4 批 4，01 §4.9-c/j/k / 06-decision-02）：
 * - 固定拒绝文案与影响摘要句式（测试逐字冻结）；
 * - 名称经既有 safe 清洗（Cc+Cf 剥离、URL / IPv4 归零、敏感样式整段省略）；
 * - 密钥编号拼在清洗后的名称之后（保持半角 #，不交给 Markdown 中性化）。
 */
import { cleanRollbackText, rollbackTargetName } from './domain-config-shared.js';

export const BUDGET_WRITE_REJECT = Object.freeze({
  aggregateMissing: '目标聚合不存在',
  kindMismatch: '只有 AI 聚合支持该操作',
  keyMissing: '访问密钥不存在或不属于该聚合',
  roleMissing: '角色不存在',
  noChange: '与当前配置一致，无需变更',
  targetChanged: '目标在确认前被改过，需要重新生成提案',
  aggregateExpired: '目标聚合已到期，无法调整路由',
  budgetOrQuota: '预算与配额至少提供一项',
  budgetEnabledRequired: '预算配置必须显式提供启用状态',
  quotaEnabledRequired: '配额配置必须显式提供启用状态',
  roleAtLeastOne: '至少提供一项角色预算变更',
  roleConflict: '同一周期不能同时设置上限与清除',
  roleBadJson: '角色预算配置损坏，无法更新',
  roleLimitInvalid: '用量上限必须是 0–1000000000 的整数',
  routingEmpty: '请至少添加一个目标',
  routingTooMany: '目标数量超过上限（100），请到管理端操作',
});

export const BUDGET_WRITE_EXEC_MESSAGES = Object.freeze({
  keyLimitsFailed: '密钥限额更新失败',
  keyToggleFailed: '访问密钥启停失败',
  routingFailed: '路由调整失败',
  roleBudgetFailed: '角色预算更新失败',
});

export const BUDGET_RECOVERY_CLAUSE =
  '执行后立即生效；系统不自动恢复；恢复需再次提案或到管理端操作';

export const BUDGET_ROUTING_FIXED_NOTES = Object.freeze({
  completeReplace: 'targets 为完整替换，须由管理员提供当前完整目标列表',
  partiallyUnavailable: '部分目标当前不可用',
  allUnavailable: '全部目标当前不可用，请求时会返回 503',
  workspaceChannelRisk:
    '若目标聚合为工作台自身模型通道，移除其对外名或全部目标不可用会使工作台运行失败，只能到管理端恢复',
});

/** 清洗名称后拼接 ` #<编号>`，总长 ≤60 码点。 */
export function keyTargetName(aggregateName: unknown, accessId: number): string {
  const base = rollbackTargetName(aggregateName);
  const suffix = ` #${accessId}`;
  const points = Array.from(base);
  const maxBase = Math.max(0, 60 - Array.from(suffix).length);
  const trimmed = points.length > maxBase ? points.slice(0, maxBase).join('') : base;
  return `${trimmed}${suffix}`;
}

export function safeTargetName(value: unknown, max = 60): string {
  return rollbackTargetName(value).slice(0, max);
}

export function cleanFieldText(value: unknown, max = 200): string {
  return cleanRollbackText(value, max);
}

export function changeText(value: unknown): string {
  if (value === null || value === undefined) return '不限';
  if (typeof value === 'boolean') return value ? '启用' : '停用';
  return String(value);
}
