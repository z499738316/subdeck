/*
 * 预算只读窗口计算（北京时间，纯函数，注入 now）：
 * - 用量分析窗口 = [T − days, T − 1] 共 days 个完整自然日（不含今日）；
 * - 异常探测：昨日 T−1、今日 T 至今、基线 = [T − 1 − days, T − 2] 共 days 个完整日。
 */
import { beijingDayKey, budgetPeriodRange } from '../../../shared/ai/budget-config.js';

export const BUDGET_DAYS_ENUM = Object.freeze([7, 30, 90] as const);
export type BudgetDays = (typeof BUDGET_DAYS_ENUM)[number];
export const BUDGET_DAYS_DEFAULT = 30;
export const BUDGET_DAY_MS = 24 * 60 * 60_000;

export function budgetDaysOf(value: unknown): BudgetDays {
  if (value === undefined || value === null) return BUDGET_DAYS_DEFAULT;
  return (BUDGET_DAYS_ENUM as readonly number[]).includes(Number(value))
    ? (Number(value) as BudgetDays)
    : BUDGET_DAYS_DEFAULT;
}

export interface AnalyzeWindow {
  days: BudgetDays;
  todayStartMs: number;
  startMs: number;
  endMs: number;
  startKey: string;
  endKey: string;
}

export function analyzeWindowOf(now: number, days: BudgetDays): AnalyzeWindow {
  const todayStartMs = budgetPeriodRange('day', now).startMs;
  const startMs = todayStartMs - days * BUDGET_DAY_MS;
  const endMs = todayStartMs;
  return {
    days,
    todayStartMs,
    startMs,
    endMs,
    startKey: beijingDayKey(startMs),
    endKey: beijingDayKey(endMs - 1),
  };
}

export interface AnomalyWindow {
  days: BudgetDays;
  todayStartMs: number;
  yesterdayStartMs: number;
  todayKey: string;
  yesterdayKey: string;
  baselineStartMs: number;
  baselineEndMs: number;
  baselineStartKey: string;
  baselineEndKey: string;
}

export function anomalyWindowOf(now: number, days: BudgetDays): AnomalyWindow {
  const todayStartMs = budgetPeriodRange('day', now).startMs;
  const yesterdayStartMs = todayStartMs - BUDGET_DAY_MS;
  const baselineStartMs = yesterdayStartMs - days * BUDGET_DAY_MS;
  return {
    days,
    todayStartMs,
    yesterdayStartMs,
    todayKey: beijingDayKey(now),
    yesterdayKey: beijingDayKey(yesterdayStartMs),
    baselineStartMs,
    baselineEndMs: yesterdayStartMs,
    baselineStartKey: beijingDayKey(baselineStartMs),
    baselineEndKey: beijingDayKey(yesterdayStartMs - 1),
  };
}

export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}
