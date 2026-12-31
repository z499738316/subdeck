/*
 * 角色管理常量与固定文案（Phase 4 批 5，01 §4.2 / §4.9-a / §4.9-g）。
 * 审计动作常量供写入点与派生测试共用；固定文案不回显提交值。
 */
import { BUDGET_HARD_LIMITS } from '../runtime/constants.js';
import { AGENT_BUDGET_TOKEN_MAX } from '../runtime/agent-budget.js';

export const AGENT_AUDIT_ACTIONS = Object.freeze({
  created: 'ai.agent.created',
  updated: 'ai.agent.updated',
  deleted: 'ai.agent.deleted',
});

export const ROLE_MESSAGES = Object.freeze({
  notFound: '角色不存在',
  revisionConflict: '角色在此期间被修改，请刷新后重试',
  nameConflict: '角色名称已被使用',
  builtinProtected: '内置角色不能删除',
  inUse: '有触发器正在使用该角色，请先修改触发器',
  lastEnabled: '至少保留一个启用的角色',
  visibilityResidue: '该名称仍有能力可见性残留，请先在能力面板清理',
  nameBuiltinReadonly: '内置角色不能改名',
  nameLength: '角色名称需为 2–64 个字符',
  nameCharset: '角色名称只能包含文字、数字、空格、下划线、连字符和间隔号',
  nameNeedAlnum: '角色名称不能只是符号或空白',
  nameNumeric: '角色名称不能是纯数字编号',
  nameCredential: '角色名称不能包含密钥或令牌样式的内容',
  promptLength: '提示词长度需在 1–8000 个字符',
  promptChars: '提示词包含不支持的字符',
  promptCredential: '提示词不能包含密钥或令牌样式的内容',
  modelFormat: '模型名只能包含字母、数字、下划线、点、冒号、斜杠和连字符，不能是地址',
  modelCredential: '模型名不能包含密钥或令牌样式的内容',
  toolOnlyReadonly: '工具策略只能包含只读工具',
  toolUnknown: '工具策略包含不存在的工具',
  toolTooMany: '工具策略最多 100 项',
  budgetRange: '预算参数超出允许范围',
  budgetUnknownKey: '预算包含未知的键',
  budgetAtLeastOne: '至少提供一个预算参数',
  budgetCorrupt: '角色预算配置损坏，无法更新',
  noChanges: '至少提供一个修改字段',
});

export const BUDGET_POLICY_KEYS = Object.freeze([
  'rounds',
  'toolCalls',
  'durationSeconds',
  'maxTokens',
  'dailyTokens',
  'monthlyTokens',
] as const);

export type BudgetPolicyKey = (typeof BUDGET_POLICY_KEYS)[number];

/** 各预算键允许范围（四维引用 BUDGET_HARD_LIMITS，日/月引用 AGENT_BUDGET_TOKEN_MAX，不写字面量）。 */
export function budgetKeyRange(key: BudgetPolicyKey): { min: number; max: number } {
  if (key === 'dailyTokens' || key === 'monthlyTokens') {
    return { min: 0, max: AGENT_BUDGET_TOKEN_MAX };
  }
  return { min: 1, max: BUDGET_HARD_LIMITS[key] };
}
