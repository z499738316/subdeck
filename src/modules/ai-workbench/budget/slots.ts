/*
 * 预算周期槽与预测（Phase 4 批 4）：聚合与角色共用的 slot 计算（只读纯函数）。
 */
import { evaluateBudgetUsage } from '../../../shared/ai/budget-config.js';
import { computeBudgetPrediction } from '../../../shared/ai/budget-forecast.js';
import type { AiBudgetValue } from '../../../types/ai.js';
import { round2, round6 } from './copy.js';
import type { CounterTotals } from './usage-read.js';
import type { BudgetRoutingView } from './routing.js';

export interface BudgetSlot {
  limitTokens: number | null;
  limitCost: number | null;
  usedTokens: number;
  usedCost: number;
  percent: number | null;
  status: string;
  prediction: { status: string; percent: number | null; limitAt: string };
}

export interface SnapshotAggregate {
  id: number;
  name: string;
  enabled: boolean;
  budgetActive: boolean;
  budgetConfigured: boolean;
  routing: BudgetRoutingView;
  day: BudgetSlot;
  month: BudgetSlot;
  exhausted: boolean;
  nearLimit: boolean;
}

export interface SnapshotRole {
  id: number;
  name: string;
  enabled: boolean;
  budgetConfigured: boolean;
  day: BudgetSlot;
  month: BudgetSlot;
  exhausted: boolean;
  nearLimit: boolean;
}

export type PeriodType = 'day' | 'month';

function periodLimit(
  budget: AiBudgetValue,
  period: PeriodType,
): { tokens: number | null; cost: number | null } {
  return period === 'month'
    ? { tokens: budget.monthlyTokens, cost: budget.monthlyCost }
    : { tokens: budget.dailyTokens, cost: budget.dailyCost };
}

export function slotFlags(
  budget: AiBudgetValue,
  active: boolean,
  period: PeriodType,
  tokens: number,
  cost: number,
): { exhausted: boolean; nearLimit: boolean } {
  if (!active) return { exhausted: false, nearLimit: false };
  const limit = periodLimit(budget, period);
  const exhausted =
    (limit.tokens !== null && tokens >= limit.tokens) ||
    (limit.cost !== null && cost >= limit.cost);
  if (exhausted) return { exhausted: true, nearLimit: false };
  const near =
    (limit.tokens !== null && limit.tokens > 0 && tokens >= limit.tokens * 0.8) ||
    (limit.cost !== null && limit.cost > 0 && cost >= limit.cost * 0.8);
  return { exhausted: false, nearLimit: near };
}

interface SlotInput {
  budget: AiBudgetValue;
  active: boolean;
  period: PeriodType;
  usage: CounterTotals;
  enforcement: boolean;
  range: { startMs: number; resetAtMs: number };
  now: number;
}

export function aggregateSlot(input: SlotInput): BudgetSlot {
  const { budget, active, period, usage, enforcement, range, now } = input;
  const limit = periodLimit(budget, period);
  const tokens = usage.tokensIn + usage.tokensOut;
  const cost = round6(usage.cost);
  if (!active) {
    return {
      limitTokens: limit.tokens,
      limitCost: limit.cost,
      usedTokens: tokens,
      usedCost: cost,
      percent: null,
      status: 'none',
      prediction: { status: 'none', percent: null, limitAt: '' },
    };
  }
  const evaluated = evaluateBudgetUsage(
    budget,
    { tokens, cost, costUnknown: usage.costUnknown, periodType: period },
    { enforcement, tokenBudget: true },
  );
  const prediction = computeBudgetPrediction({
    budget,
    usage: { tokens, cost },
    periodType: period,
    tokenBudget: true,
    range,
    now,
  });
  return {
    limitTokens: limit.tokens,
    limitCost: limit.cost,
    usedTokens: tokens,
    usedCost: cost,
    percent: evaluated.percent === null ? null : round2(evaluated.percent),
    status: evaluated.status,
    prediction: {
      status: prediction.status,
      percent: prediction.percent === null ? null : round2(prediction.percent),
      limitAt: prediction.limitAt,
    },
  };
}

interface RoleSlotInput {
  limits: { dailyTokens: number | null; monthlyTokens: number | null };
  period: PeriodType;
  usedTokens: number;
  range: { startMs: number; resetAtMs: number };
  now: number;
}

export function roleSlot(input: RoleSlotInput): BudgetSlot {
  const { limits, period, usedTokens, range, now } = input;
  const limit = period === 'month' ? limits.monthlyTokens : limits.dailyTokens;
  if (limit === null) {
    return {
      limitTokens: null,
      limitCost: null,
      usedTokens,
      usedCost: 0,
      percent: null,
      status: 'none',
      prediction: { status: 'none', percent: null, limitAt: '' },
    };
  }
  const rawPercent = limit <= 0 ? 100 : Math.min(100, (usedTokens / limit) * 100);
  const percent = round2(rawPercent);
  const status = usedTokens >= limit ? 'limit' : percent >= 80 ? 'warn' : 'ok';
  const budget: AiBudgetValue = {
    enabled: true,
    dailyTokens: limits.dailyTokens,
    monthlyTokens: limits.monthlyTokens,
    dailyCost: null,
    monthlyCost: null,
    softPercent: 80,
    hardAction: 'reject',
  };
  const prediction = computeBudgetPrediction({
    budget,
    usage: { tokens: usedTokens, cost: 0 },
    periodType: period,
    tokenBudget: true,
    range,
    now,
  });
  return {
    limitTokens: limit,
    limitCost: null,
    usedTokens,
    usedCost: 0,
    percent,
    status,
    prediction: {
      status: prediction.status,
      percent: prediction.percent === null ? null : round2(prediction.percent),
      limitAt: prediction.limitAt,
    },
  };
}
