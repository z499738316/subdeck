/*
 * AI 预算管家 3 条只读路由契约（Phase 4 批 4，01 §4.9-a / 06-decision-02）：
 * - 挂 `/api/v1/ai-workbench` 前缀、GET + risk=read，经工作台前缀能力声明例外逐条精确登记；
 * - Cookie-only（policy.ts 逐条登记）、no-store；入参 schema 与工具分发共用；
 * - 纯常量，不 import Fastify / db / 环境。
 */
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
  type ToolName,
} from '../../../modules/ai-workbench/tools/schemas.js';
import {
  BUDGET_READ_TOOL_NAMES,
  type BudgetReadToolName,
} from '../../../modules/ai-workbench/budget/tool-names.js';
import { AI_WORKBENCH_BUDGET_SCHEMAS } from './ai-workbench-budget-schemas.js';

export { AI_WORKBENCH_BUDGET_SCHEMAS };

/** 3 条预算只读路由专属理由（≤120 字、无地址/路径/敏感词）。 */
export const BUDGET_AI_REASON = '预算只读分析：本地用量与预算计数投影，不含凭据、公开链接与地址';

const QUERY_NAME: Record<BudgetReadToolName, string> = {
  analyze_ai_usage: 'AiWorkbenchBudgetUsageAnalysisQuery',
  detect_ai_spend_anomaly: 'AiWorkbenchBudgetSpendAnomalyQuery',
  get_ai_budget_status: 'AiWorkbenchBudgetStatusQuery',
};
const RESPONSE_NAME: Record<BudgetReadToolName, string> = {
  analyze_ai_usage: 'AiWorkbenchBudgetUsageAnalysisResponse',
  detect_ai_spend_anomaly: 'AiWorkbenchBudgetSpendAnomalyResponse',
  get_ai_budget_status: 'AiWorkbenchBudgetStatusResponse',
};
const SUMMARY: Record<BudgetReadToolName, string> = {
  analyze_ai_usage: 'AI 用量趋势与调用质量分析（窗口 / 构成 / 质量 / 固定码建议）',
  detect_ai_spend_anomaly: '异常消费探测（基线对比 / 固定阈值 / 只读）',
  get_ai_budget_status: '按角色与用途的预算状态（聚合 / 密钥计数 / 模型 / 角色）',
};

export const AI_WORKBENCH_BUDGET_ROUTES = Object.freeze(
  BUDGET_READ_TOOL_NAMES.map((tool) => {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    return {
      method: 'GET',
      path: operation.path,
      operationId: operation.operationId,
      ai: {
        tool,
        description: TOOL_DESCRIPTIONS[tool as ToolName],
        risk: 'read' as const,
        inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
      },
      aiReason: BUDGET_AI_REASON,
      summary: SUMMARY[tool],
      query: QUERY_NAME[tool],
      success: { status: 200, schema: RESPONSE_NAME[tool] },
      errors: [401, 403, 405, 422, 500],
    };
  }),
);
