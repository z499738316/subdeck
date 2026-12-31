/*
 * 预算管家工具名清单（Phase 4 批 4）：3 个路由型只读工具。
 * 契约、路由、执行器、角色同步共用同一来源。
 */
export const BUDGET_READ_TOOL_NAMES = Object.freeze([
  'analyze_ai_usage',
  'detect_ai_spend_anomaly',
  'get_ai_budget_status',
] as const);
export type BudgetReadToolName = (typeof BUDGET_READ_TOOL_NAMES)[number];

export function isBudgetReadToolName(value: unknown): value is BudgetReadToolName {
  return typeof value === 'string' && (BUDGET_READ_TOOL_NAMES as readonly string[]).includes(value);
}
