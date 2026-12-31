/*
 * analyze_ai_usage 固定码建议（Phase 4 批 4，01 §4.9-f）：每码至多 1 条、最多 8 条、
 * 固定顺序；只读基于窗口数据与当前周期预算快照，不自动生成提案。
 */
import {
  BUDGET_RECOMMENDATION_CODES,
  BUDGET_RECOMMENDATION_MESSAGES,
  type BudgetRecommendationCode,
} from './copy.js';
import type { CallQuality } from './quality.js';
import type { BudgetSnapshot } from './snapshot.js';
import type { CompositionResult, Sums } from './usage-read.js';

export interface RecommendationInput {
  filtered: boolean;
  aggregateId?: number;
  overview: Sums;
  byModel: CompositionResult['byModel'];
  byAggregate: CompositionResult['byAggregate'];
  aggregateCosts: Array<{ id: number; cost: number }>;
  byRole: CompositionResult['byRole'];
  quality: CallQuality;
  snapshot: BudgetSnapshot | null;
}

function recommendConditions(
  input: RecommendationInput,
): Record<BudgetRecommendationCode, boolean> {
  const { overview, quality, snapshot } = input;
  const topCost = Math.max(
    ...input.byModel.map((item) => item.cost),
    ...input.byAggregate.map((item) => item.cost),
    0,
  );
  const nearLimit =
    (snapshot?.aggregates ?? [])
      .filter((row) => !input.filtered || row.id === input.aggregateId)
      .some((row) => row.nearLimit) ||
    (!input.filtered && (snapshot?.workbenchRoles ?? []).some((row) => row.nearLimit));
  const exceeded =
    (snapshot?.aggregates ?? [])
      .filter((row) => !input.filtered || row.id === input.aggregateId)
      .some((row) => row.day.status === 'limit' || row.month.status === 'limit') ||
    (!input.filtered && (snapshot?.workbenchRoles ?? []).some((row) => row.exhausted));
  const costRows = input.aggregateCosts
    .filter((row) => row.cost > 0)
    .sort((a, b) => b.cost - a.cost || a.id - b.id);
  const topCount = costRows.length ? Math.max(1, Math.ceil(costRows.length * 0.2)) : 0;
  const activeMap = new Map((snapshot?.aggregates ?? []).map((row) => [row.id, row.budgetActive]));
  const configuredMap = new Map(
    (snapshot?.workbenchRoles ?? []).map((row) => [row.id, row.budgetConfigured]),
  );
  const unconfiguredAggregate = costRows.slice(0, topCount).some((row) => !activeMap.get(row.id));
  const unconfiguredRole = input.filtered
    ? false
    : input.byRole.some(
        (row) =>
          (row.requests > 0 || row.tokensIn + row.tokensOut > 0) && !configuredMap.get(row.id),
      );
  return {
    high_cost_concentration: overview.cost >= 1 && topCost > 0 && topCost / overview.cost >= 0.7,
    high_error_rate:
      quality.qualitySource === 'logs' &&
      quality.errorRate !== null &&
      quality.errorRate >= 10 &&
      quality.requests >= 50,
    high_latency:
      quality.qualitySource === 'logs' &&
      quality.latencyP95Ms !== null &&
      quality.latencyP95Ms >= 30_000 &&
      quality.requests >= 30,
    high_retry_rate:
      quality.retryShare !== null && quality.retryShare >= 20 && quality.requests >= 50,
    budget_near_limit: nearLimit,
    budget_exceeded: exceeded,
    budget_not_configured: unconfiguredAggregate || unconfiguredRole,
    high_estimated_share:
      overview.requests >= 50 && overview.estimatedRequests / overview.requests >= 0.5,
  };
}

export function buildRecommendations(
  input: RecommendationInput,
): Array<{ recommendationCode: string; message: string }> {
  const flags = recommendConditions(input);
  return BUDGET_RECOMMENDATION_CODES.filter((code) => flags[code]).map((code) => ({
    recommendationCode: code,
    message: BUDGET_RECOMMENDATION_MESSAGES[code],
  }));
}
