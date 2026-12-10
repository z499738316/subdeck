/*
 * AI 预算线性外推（4.11.0）：只读纯函数，不访问 DB/设置/通知。
 *
 * 周期固定为北京时间自然日/自然月（由 budgetPeriodRange 给出 start/resetAt）。
 * 预测使用率允许 >100%，与页面现有 percent（0–100 截断）分开；
 * 只用于展示：不写库、不告警、不影响 429/warn 判定。
 */
import type { AiBudgetUsage, AiBudgetValue } from '../../types/ai.js';

interface BudgetPrediction {
  status: string;
  percent: number | null;
  projectedTokens: number | null;
  projectedCost: number | null;
  limitAt: string;
  elapsedPercent: number;
}

interface BudgetMetric {
  key: string;
  limit: number;
  used: number;
}

interface MappedBudgetMetric extends BudgetMetric {
  projected: number;
}

interface BudgetPredictionInput {
  budget?: AiBudgetValue | null;
  usage?: AiBudgetUsage | null;
  periodType?: unknown;
  tokenBudget?: unknown;
  range?: { startMs?: unknown; resetAtMs?: unknown } | null;
  now?: unknown;
}

function finiteNonNegative(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function round1(value: unknown) {
  return Math.round(Number(value) * 10) / 10;
}

function round6(value: unknown) {
  return Math.round(Number(value) * 1_000_000) / 1_000_000;
}

function unavailable(elapsedPercent: number): BudgetPrediction {
  return {
    status: 'unavailable',
    percent: null,
    projectedTokens: null,
    projectedCost: null,
    limitAt: '',
    elapsedPercent,
  };
}

function emptyResult(status: string, elapsedPercent: number): BudgetPrediction {
  return {
    status,
    percent: null,
    projectedTokens: null,
    projectedCost: null,
    limitAt: '',
    elapsedPercent,
  };
}

/** 限额为 0 视为已耗尽（现有零额度语义），不显示过去时间。 */
function isExhausted(metric: BudgetMetric) {
  return metric.limit !== null && metric.limit !== undefined && metric.used >= metric.limit;
}

function applicableMetrics({
  budget,
  usage,
  periodType,
  tokenBudget,
}: {
  budget?: AiBudgetValue | null;
  usage: { tokens: number; cost: number };
  periodType: unknown;
  tokenBudget: unknown;
}) {
  const tokenLimit = tokenBudget
    ? periodType === 'month'
      ? budget?.monthlyTokens
      : budget?.dailyTokens
    : null;
  const costLimit = periodType === 'month' ? budget?.monthlyCost : budget?.dailyCost;
  const metrics: BudgetMetric[] = [];
  if (tokenLimit !== null && tokenLimit !== undefined) {
    metrics.push({ key: 'tokens', limit: finiteNonNegative(tokenLimit), used: usage.tokens });
  }
  if (costLimit !== null && costLimit !== undefined) {
    metrics.push({ key: 'cost', limit: finiteNonNegative(costLimit), used: usage.cost });
  }
  return metrics;
}

function periodBounds(range: { startMs?: unknown; resetAtMs?: unknown } | null | undefined) {
  const startMs = Number(range?.startMs);
  const resetAtMs = Number(range?.resetAtMs);
  const span = resetAtMs - startMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(resetAtMs) || !(span > 0)) return null;
  return { startMs, resetAtMs, span };
}

function elapsedOf(bounds: { startMs: number; span: number }, nowMs: number) {
  const ratio = Number.isFinite(nowMs) ? (nowMs - bounds.startMs) / bounds.span : 0;
  return Math.min(1, Math.max(0, ratio));
}

function zeroResult(
  metrics: BudgetMetric[],
  tokenBudget: unknown,
  elapsedPercent: number,
): BudgetPrediction {
  return {
    status: 'zero',
    percent: 0,
    projectedTokens: tokenBudget ? 0 : null,
    projectedCost: metrics.some((metric) => metric.key === 'cost') ? 0 : null,
    limitAt: '',
    elapsedPercent,
  };
}

/** 预计达到限额 = 周期开始 + 已过时长 × (限额 ÷ 已用量)；取最先到达的指标。 */
function firstLimitAt(
  metrics: MappedBudgetMetric[],
  { startMs, resetAtMs, nowMs }: { startMs: number; resetAtMs: number; nowMs: number },
) {
  const elapsedMs = Math.max(0, Math.min(resetAtMs, nowMs) - startMs);
  let earliest = Infinity;
  for (const metric of metrics) {
    if (!(metric.used > 0) || metric.limit === 0) continue;
    const projected = metric.used / Math.max(Number.EPSILON, elapsedMs / (resetAtMs - startMs));
    if (projected < metric.limit) continue;
    const at = startMs + elapsedMs * (metric.limit / metric.used);
    if (Number.isFinite(at) && at < earliest) earliest = at;
  }
  if (!Number.isFinite(earliest) || earliest > resetAtMs + 1) return '';
  return new Date(Math.min(earliest, resetAtMs)).toISOString();
}

/**
 * input.budget：归一化后的预算（dailyTokens/monthlyTokens/dailyCost/monthlyCost）。
 * input.usage：当前周期已用量。
 * input.periodType：day/month。
 * input.tokenBudget：token 预算是否适用（非 token 计费为 false）。
 * input.range：当前周期范围（绝对毫秒）。
 * input.now：当前时间（绝对毫秒）。
 */
export function computeBudgetPrediction({
  budget,
  usage = {},
  periodType = 'day',
  tokenBudget = true,
  range,
  now,
}: BudgetPredictionInput = {}): BudgetPrediction {
  const bounds = periodBounds(range);
  if (!bounds) return emptyResult('unavailable', 0);
  const { startMs, resetAtMs } = bounds;
  const nowMs = Number(now);
  const boundedRatio = elapsedOf(bounds, nowMs);
  const elapsedPercent = round1(boundedRatio * 100);
  if (elapsedPercent < 5) return unavailable(elapsedPercent);

  const tokens = finiteNonNegative(usage.tokens);
  const cost = finiteNonNegative(usage.cost);
  const metrics = applicableMetrics({
    budget,
    usage: { tokens, cost },
    periodType,
    tokenBudget,
  });
  if (!metrics.length) return emptyResult('none', elapsedPercent);
  if (metrics.some(isExhausted)) return emptyResult('exhausted', elapsedPercent);

  const mapped = metrics.map((metric) => ({
    ...metric,
    projected: metric.used / boundedRatio,
  }));
  if (!mapped.some((metric) => metric.used > 0)) {
    return zeroResult(metrics, tokenBudget, elapsedPercent);
  }
  const tokenMetric = mapped.find((metric) => metric.key === 'tokens');
  const costMetric = mapped.find((metric) => metric.key === 'cost');
  const percentages = mapped
    .filter((metric) => metric.limit > 0)
    .map((metric) => (metric.projected / metric.limit) * 100);
  const percent = percentages.length ? round1(Math.max(...percentages)) : null;
  return {
    status: 'ok',
    percent,
    projectedTokens: tokenMetric ? Math.round(tokenMetric.projected) : null,
    projectedCost: costMetric ? round6(costMetric.projected) : null,
    limitAt: firstLimitAt(mapped, { startMs, resetAtMs, nowMs }),
    elapsedPercent,
  };
}
