/*
 * AI 工作台用量汇入（Phase 1 批次 2，Q2 / K2 / T9-04）：
 * - 不新增用量明细表；以现有 ai_usage_counters 体系扩维度：scope_type='workbench'，
 *   scope_id = 角色编号，按 day / month 两个周期与网关记录器同一套周期键（budgetPeriodRange）；
 * - 与预算拦截读取的维度集合（aggregate / key / model）不相交，工作台用量不占网关转发预算；
 * - 工作台模型调用不经网关分发器，不会再触发网关记录器（无重复计数）；
 * - 行内只有数值与时间，不含提示词、密钥标识、上游地址。
 * 本文件是 ai-gateway 对外公开的工作台用量写入口（工作台模块只调用本函数，不直接写本表）。
 */
import { budgetPeriodRange } from '../../../shared/ai/budget-config.js';
import type { PlatformDatabase } from '../../../types/db.js';

export const WORKBENCH_USAGE_SCOPE = 'workbench';

export interface WorkbenchUsageInput {
  agentId: number;
  tokensIn: number;
  tokensOut: number;
  /** 估算成本；沿用全局三键配置时无模型资源定价行，调用方传 0 并置 costUnknown。 */
  cost: number;
  costUnknown: boolean;
  estimated: boolean;
  now?: number;
}

function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export interface WorkbenchUsageRecorder {
  (input: WorkbenchUsageInput): void;
}

/** 工作台用量记录器：与网关记录器同一张表、同一周期键、同一累加语义（ON CONFLICT 累加）。 */
export function createWorkbenchUsageRecorder(
  db: PlatformDatabase,
  clock: () => number = Date.now,
): WorkbenchUsageRecorder {
  const statement = db.prepare(
    `INSERT INTO ai_usage_counters
       (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
        requests, billable_requests, cost, cost_unknown, characters, audio_seconds,
        images, video_seconds, estimated_requests, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?, 0, 0, 0, 0, ?, ?)
     ON CONFLICT(scope_type, scope_id, period_type, period_key) DO UPDATE SET
       tokens_in = tokens_in + excluded.tokens_in,
       tokens_out = tokens_out + excluded.tokens_out,
       requests = requests + 1,
       cost = cost + excluded.cost,
       cost_unknown = cost_unknown + excluded.cost_unknown,
       estimated_requests = estimated_requests + excluded.estimated_requests,
       updated_at = excluded.updated_at`,
  );
  return function recordWorkbenchUsage(input: WorkbenchUsageInput): void {
    const current = input.now ?? clock();
    const updatedAt = new Date(current).toISOString();
    const costUnknown = input.costUnknown ? 1 : 0;
    const estimated = input.estimated ? 1 : 0;
    for (const periodType of ['day', 'month'] as const) {
      statement.run(
        WORKBENCH_USAGE_SCOPE,
        Number(input.agentId),
        periodType,
        budgetPeriodRange(periodType, current).key,
        nonNegative(input.tokensIn),
        nonNegative(input.tokensOut),
        nonNegative(input.cost),
        costUnknown,
        estimated,
        updatedAt,
      );
    }
  };
}
