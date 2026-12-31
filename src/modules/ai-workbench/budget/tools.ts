/*
 * 预算管家只读工具统一入口（Phase 4 批 4）：
 * HTTP 路由、工具分发器与会话 / 触发器运行共用同一校验 + 计算 + 白名单投影 + 敏感复扫
 * （HTTP 响应不比工具结果更宽）；只读本地库、零写入、零出站、阈值只来自常量。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { projectWhitelist, scanSensitive } from '../tools/projection.js';
import { validateArgs } from '../tools/validate.js';
import { throwIfAborted } from '../tools/support.js';
import { TOOL_INPUT_SCHEMAS, type ToolName } from '../tools/schemas.js';
import { ToolDispatchError } from '../tools/types.js';
import type { ExecutorMap, ToolExecutor } from '../tools/executors-data.js';
import { BUDGET_TEMPLATES } from './templates.js';
import { isBudgetReadToolName, type BudgetReadToolName } from './tool-names.js';
import { computeUsageAnalysis } from './usage-analysis.js';
import { computeSpendAnomaly } from './anomaly.js';
import { computeBudgetStatus } from './status.js';

export function computeBudgetRaw(
  db: PlatformDatabase,
  toolName: BudgetReadToolName,
  args: Record<string, unknown>,
  now: number,
  startedAt: number,
): Record<string, unknown> {
  if (toolName === 'analyze_ai_usage') return computeUsageAnalysis(db, args, now, startedAt);
  if (toolName === 'detect_ai_spend_anomaly') return computeSpendAnomaly(db, args, now, startedAt);
  return computeBudgetStatus(db, args, now, startedAt);
}

export function finishBudgetResult(toolName: string, raw: unknown): Record<string, unknown> {
  const template = BUDGET_TEMPLATES[toolName];
  if (!template) throw new ToolDispatchError('unknown_tool', '工具未注册');
  const projected = projectWhitelist(template, raw);
  if (scanSensitive(projected).length > 0) {
    throw new ToolDispatchError('closed', '结果未通过安全复扫');
  }
  return projected;
}

/** HTTP 与直接调用共用入口（OpenAPI 查询参数校验 + 投影复扫）。 */
export function runBudgetRead(
  db: PlatformDatabase,
  toolName: string,
  rawArgs: Record<string, unknown>,
  now: () => number,
): Record<string, unknown> {
  if (!isBudgetReadToolName(toolName)) throw new ToolDispatchError('unknown_tool', '工具未注册');
  const args = validateArgs(TOOL_INPUT_SCHEMAS[toolName as ToolName], rawArgs);
  const startedAt = now();
  const raw = computeBudgetRaw(db, toolName, args, startedAt, startedAt);
  return finishBudgetResult(toolName, raw);
}

export function createBudgetExecutors(db: PlatformDatabase, clock: () => number): ExecutorMap {
  const executors: Partial<Record<ToolName, ToolExecutor>> = {};
  for (const toolName of [
    'analyze_ai_usage',
    'detect_ai_spend_anomaly',
    'get_ai_budget_status',
  ] as const) {
    executors[toolName] = (args, signal) => {
      throwIfAborted(signal);
      const startedAt = clock();
      return computeBudgetRaw(db, toolName, args, startedAt, startedAt);
    };
  }
  return executors;
}
