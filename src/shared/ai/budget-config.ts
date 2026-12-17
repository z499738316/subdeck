/*
 * D8 预算配置、周期与状态计算（1.30.0）。
 *
 * 本模块刻意不依赖数据库：src/db.js 需要读取 resources.ai_budget，
 * 而计数与告警在 src/ai-budget.js 中实现。所有周期固定按 Asia/Shanghai
 * 解释（UTC+8，无夏令时），不依赖服务器 TZ；时间边界全部可注入 now，
 * 便于测试 23:59/00:00 与月末/月初。
 */

import { pad2 } from '../string.js';
import type { AiBudgetUsage, AiBudgetValue } from '../../types/ai.js';

export const AI_BUDGET_PERIODS = ['day', 'month'];
export const AI_BUDGET_DEFAULT_SOFT_PERCENT = 80;
export const AI_BUDGET_HARD_ACTIONS = ['reject', 'warn'];
export const AI_BUDGET_DEFAULT_HARD_ACTION = 'reject';
export const AI_BUDGET_TOKEN_MAX = 1_000_000_000_000;
export const AI_BUDGET_COST_MAX = 1_000_000_000;
export const AI_BUDGET_LIMIT_KEYS = ['dailyTokens', 'monthlyTokens', 'dailyCost', 'monthlyCost'];

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

export const DEFAULT_AI_BUDGET: Readonly<AiBudgetValue> = Object.freeze({
  enabled: false,
  dailyTokens: null,
  monthlyTokens: null,
  dailyCost: null,
  monthlyCost: null,
  softPercent: AI_BUDGET_DEFAULT_SOFT_PERCENT,
  hardAction: AI_BUDGET_DEFAULT_HARD_ACTION,
});

type AiBudgetLimitKey = 'dailyTokens' | 'monthlyTokens' | 'dailyCost' | 'monthlyCost';

interface AiBudgetNormalizeResult {
  errors: string[];
  errorDetails: Array<{ field: string; message: string }>;
  value: AiBudgetValue;
}

interface AiBudgetMetric {
  limit: number | null;
  used: number;
  percent: number | null;
}

interface AiBudgetMetrics {
  tokens: AiBudgetMetric;
  cost: AiBudgetMetric;
}

interface AiBudgetWorst extends AiBudgetMetric {
  metric: string;
}

interface AiBudgetEvaluation {
  active: boolean;
  periodType: string;
  costUnknown: number;
  metrics: AiBudgetMetrics;
  percent: number | null;
  status: string;
  worst: AiBudgetWorst | null;
  exhausted: boolean;
}

function beijingParts(nowMs: unknown) {
  const date = new Date(Number(nowMs) + BEIJING_OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

/** 北京时间自然日键：YYYY-MM-DD。 */
export function beijingDayKey(nowMs: unknown = Date.now()) {
  const parts = beijingParts(nowMs);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

/** 北京时间自然月键：YYYY-MM。 */
export function beijingMonthKey(nowMs: unknown = Date.now()) {
  const parts = beijingParts(nowMs);
  return `${parts.year}-${pad2(parts.month)}`;
}

export function budgetPeriodKey(periodType: unknown, nowMs: unknown = Date.now()) {
  return periodType === 'month' ? beijingMonthKey(nowMs) : beijingDayKey(nowMs);
}

/**
 * 当前周期的开始与下一周期重置点（绝对毫秒时间戳，UTC 表示）。
 * 日：北京时间次日 00:00；月：北京时间次月 1 日 00:00。
 */
export function budgetPeriodRange(periodType: unknown, nowMs: unknown = Date.now()) {
  const parts = beijingParts(nowMs);
  if (periodType === 'month') {
    const startMs = Date.UTC(parts.year, parts.month - 1, 1) - BEIJING_OFFSET_MS;
    const resetAtMs = Date.UTC(parts.year, parts.month, 1) - BEIJING_OFFSET_MS;
    return {
      key: `${parts.year}-${pad2(parts.month)}`,
      startMs,
      resetAtMs,
    };
  }
  const startMs = Date.UTC(parts.year, parts.month - 1, parts.day) - BEIJING_OFFSET_MS;
  const resetAtMs = Date.UTC(parts.year, parts.month - 1, parts.day + 1) - BEIJING_OFFSET_MS;
  return {
    key: `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`,
    startMs,
    resetAtMs,
  };
}

/** Retry-After 秒数：向上取整，最小 1，最大 86400（契约上限）。 */
export function budgetRetryAfterSeconds(resetAtMs: unknown, nowMs: unknown = Date.now()) {
  const seconds = Math.ceil((Number(resetAtMs) - Number(nowMs)) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return 1;
  return Math.min(86_400, Math.max(1, seconds));
}

/** 13 个月保留的周期键下限：早于该键的行可删除。 */
export function budgetRetentionCutoff(periodType: unknown, nowMs: unknown = Date.now()) {
  const parts = beijingParts(nowMs);
  let year = parts.year;
  let month = parts.month - 13;
  while (month <= 0) {
    month += 12;
    year -= 1;
  }
  return periodType === 'month' ? `${year}-${pad2(month)}` : `${year}-${pad2(month)}-01`;
}

const DECIMAL_NUMBER_PATTERN = /^-?\d+(?:\.\d+)?$/;

function normalizeLimit(
  value: unknown,
  { field, integer = false, max }: { field: string; integer?: boolean; max: number },
): { value: number | null } | { error: string; field: string } {
  if (value === undefined || value === null) return { value: null };
  let number: number;
  let text: string;
  if (typeof value === 'string') {
    text = value.trim();
    if (!text) return { value: null };
    // 严格十进制：拒绝十六进制/指数/空白等非十进制写法；负号在下方按负数范围拒绝。
    if (!DECIMAL_NUMBER_PATTERN.test(text)) return { error: '必须是数字', field };
    number = Number(text);
  } else if (typeof value === 'number') {
    number = value;
    text = String(value);
  } else {
    // 布尔/对象/数组等非数字类型不得经 Number() 隐式转换。
    return { error: '必须是数字', field };
  }
  if (!Number.isFinite(number)) return { error: '必须是数字', field };
  if (number < 0) return { error: '不能为负数', field };
  if (number > max) return { error: `不能超过 ${max}`, field };
  if (integer) {
    if (!Number.isInteger(number)) return { error: '必须是整数', field };
    return { value: number === 0 ? 0 : number };
  }
  // 数字同样按字符串检查小数位：1e-7 等指数表示不接受。
  if (!DECIMAL_NUMBER_PATTERN.test(text)) return { error: '必须是数字', field };
  const fraction = text.includes('.') ? (text.split('.')[1] ?? '') : '';
  if (fraction.replace(/0+$/, '').length > 6) {
    return { error: '最多 6 位小数', field };
  }
  return { value: number === 0 ? 0 : number };
}

export function normalizeBool(value: unknown, fallback: boolean) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'false' || text === '0' || text === 'off') return false;
    if (text === 'true' || text === '1' || text === 'on') return true;
  }
  return Boolean(value);
}

function budgetErrorCollector(strict: boolean) {
  const errors: string[] = [];
  const errorDetails: Array<{ field: string; message: string }> = [];
  const addError = (message: string, field: string) => {
    errors.push(message);
    errorDetails.push({ field: `ai.budget.${field}`, message });
  };
  const fallbackValue = (error: string, field: string) => {
    if (strict) addError(error, field);
  };
  return { errors, errorDetails, fallbackValue };
}

function normalizeBudgetLimits(
  value: AiBudgetValue,
  raw: Record<string, unknown>,
  fallbackValue: (error: string, field: string) => void,
) {
  for (const [key, integer, max] of [
    ['dailyTokens', true, AI_BUDGET_TOKEN_MAX],
    ['monthlyTokens', true, AI_BUDGET_TOKEN_MAX],
    ['dailyCost', false, AI_BUDGET_COST_MAX],
    ['monthlyCost', false, AI_BUDGET_COST_MAX],
  ] as Array<[AiBudgetLimitKey, boolean, number]>) {
    const result = normalizeLimit(raw[key], { field: key, integer, max });
    if ('error' in result) {
      const label = key === 'dailyTokens' || key === 'monthlyTokens' ? 'Token 限额' : '费用限额';
      fallbackValue(`${label}${result.error}`, key);
      value[key] = null;
    } else {
      value[key] = result.value;
    }
  }
}

function normalizeSoftPercent(
  raw: Record<string, unknown>,
  fallbackValue: (error: string, field: string) => void,
) {
  if (raw.softPercent === undefined || raw.softPercent === null || raw.softPercent === '') {
    return AI_BUDGET_DEFAULT_SOFT_PERCENT;
  }
  const soft = normalizeLimit(raw.softPercent, {
    field: 'softPercent',
    integer: true,
    max: 95,
  });
  if ('error' in soft || soft.value === null || soft.value < 50) {
    fallbackValue('软阈值必须是 50–95 的整数', 'softPercent');
    return AI_BUDGET_DEFAULT_SOFT_PERCENT;
  }
  return soft.value;
}

function normalizeHardAction(
  raw: Record<string, unknown>,
  fallbackValue: (error: string, field: string) => void,
) {
  if (raw.hardAction === undefined || raw.hardAction === null || raw.hardAction === '') {
    return AI_BUDGET_DEFAULT_HARD_ACTION;
  }
  if (typeof raw.hardAction !== 'string') {
    fallbackValue('硬限额动作必须是 reject 或 warn', 'hardAction');
    return AI_BUDGET_DEFAULT_HARD_ACTION;
  }
  const action = raw.hardAction.trim();
  if (!AI_BUDGET_HARD_ACTIONS.includes(action)) {
    fallbackValue('硬限额动作必须是 reject 或 warn', 'hardAction');
    return AI_BUDGET_DEFAULT_HARD_ACTION;
  }
  return action;
}

/**
 * 归一化并校验预算。空值/缺省 = 不限制；0 是合法额度。
 * `strict=false` 用于读取旧数据：非法字段回退默认值而不是报错。
 */
export function normalizeAiBudget(
  input: unknown = {},
  { strict = true }: { strict?: boolean } = {},
): AiBudgetNormalizeResult {
  if (strict && (input === null || typeof input !== 'object' || Array.isArray(input))) {
    const message = '预算配置必须是对象';
    return {
      errors: [message],
      errorDetails: [{ field: 'ai.budget', message }],
      value: { ...DEFAULT_AI_BUDGET },
    };
  }
  const raw = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<
    string,
    unknown
  >;
  const { errors, errorDetails, fallbackValue } = budgetErrorCollector(strict);
  const value: AiBudgetValue = {
    enabled: normalizeBool(raw.enabled, false),
    dailyTokens: null,
    monthlyTokens: null,
    dailyCost: null,
    monthlyCost: null,
    softPercent: AI_BUDGET_DEFAULT_SOFT_PERCENT,
    hardAction: AI_BUDGET_DEFAULT_HARD_ACTION,
  };
  normalizeBudgetLimits(value, raw, fallbackValue);
  value.softPercent = normalizeSoftPercent(raw, fallbackValue);
  value.hardAction = normalizeHardAction(raw, fallbackValue);
  return { errors, errorDetails, value };
}

/** 从数据库 JSON 文本读取预算；损坏/空值按未配置处理，绝不抛错。 */
export function parseAiBudget(text: unknown): AiBudgetValue {
  if (!text) return { ...DEFAULT_AI_BUDGET };
  let parsed: unknown = text;
  if (typeof text === 'string') {
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ...DEFAULT_AI_BUDGET };
    }
  }
  return normalizeAiBudget(parsed, { strict: false }).value;
}

/** 序列化为数据库文本：未配置（无启用且无任何上限）时返回空串。 */
export function serializeAiBudget(budget: unknown) {
  const value = normalizeAiBudget(budget, { strict: false }).value;
  if (!budgetHasConfig(value)) return '';
  return JSON.stringify(value);
}

export function budgetHasConfig(budget: unknown) {
  if (!budget || typeof budget !== 'object') return false;
  return (
    Boolean((budget as Record<string, unknown>).enabled) ||
    AI_BUDGET_LIMIT_KEYS.some(
      (key) =>
        (budget as Record<string, unknown>)[key] !== null &&
        (budget as Record<string, unknown>)[key] !== undefined,
    )
  );
}

/* 资源与聚合预算响应共用：无有效预算配置时返回 null。 */
export function budgetPayload(budget: unknown): AiBudgetValue | null {
  const value = normalizeAiBudget(budget || {}, { strict: false }).value;
  return budgetHasConfig(value) ? value : null;
}

export function budgetIsActive(budget: unknown) {
  return Boolean(
    budget &&
    (budget as Record<string, unknown>).enabled &&
    AI_BUDGET_LIMIT_KEYS.some(
      (key) =>
        (budget as Record<string, unknown>)[key] !== null &&
        (budget as Record<string, unknown>)[key] !== undefined,
    ),
  );
}

export function budgetPeriodLabel(periodType: unknown) {
  return periodType === 'month' ? '月' : '日';
}

function percentOf(used: number, limit: number | null | undefined) {
  if (limit === null || limit === undefined) return null;
  if (limit <= 0) return 100;
  return Math.min(100, (Math.max(0, used) / limit) * 100);
}

/**
 * 计算一个周期内的预算状态。usage 字段：
 * { tokens, cost, costUnknown }。返回：
 * { active, costUnknown, metrics, percent, status, worst, exhausted }
 * status：ok / warn / limit / paused（全局执行关闭）。
 * 费用未知只做标记，不参与“未知金额”拦截；已知费用仍按限额判断。
 */
export function evaluateBudgetUsage(
  budget: unknown,
  usage: AiBudgetUsage = {},
  { enforcement = true, tokenBudget = true }: { enforcement?: unknown; tokenBudget?: unknown } = {},
): AiBudgetEvaluation {
  const value: AiBudgetValue =
    budget && typeof budget === 'object' ? (budget as AiBudgetValue) : DEFAULT_AI_BUDGET;
  const tokens = Math.max(0, Number(usage.tokens) || 0);
  const cost = Math.max(0, Number(usage.cost) || 0);
  const softPercent = Number(value.softPercent) || AI_BUDGET_DEFAULT_SOFT_PERCENT;
  const periodType = usage.periodType === 'month' ? 'month' : 'day';
  // 非 token 计费类型：已保存的 token 限额保留在配置里，但不参与拦截/告警。
  const tokenLimit = tokenBudget
    ? periodType === 'month'
      ? value.monthlyTokens
      : value.dailyTokens
    : null;
  const costLimit = periodType === 'month' ? value.monthlyCost : value.dailyCost;
  const metrics: AiBudgetMetrics = {
    tokens: {
      limit: tokenLimit ?? null,
      used: tokens,
      percent: percentOf(tokens, tokenLimit),
    },
    cost: {
      limit: costLimit ?? null,
      used: cost,
      percent: percentOf(cost, costLimit),
    },
  };
  const active = budgetIsActive(value);
  const relevant = Object.entries(metrics).filter(([, metric]) => metric.limit !== null);
  let worst: AiBudgetWorst | null = null;
  for (const [key, metric] of relevant) {
    if (!worst || (metric.percent ?? 0) > (worst.percent ?? 0)) {
      worst = { metric: key, ...metric };
    }
  }
  const exhausted = relevant.some(
    ([, metric]) => metric.limit !== null && metric.used >= metric.limit,
  );
  let status = 'ok';
  if (!enforcement) status = 'paused';
  else if (exhausted) status = value.hardAction === 'warn' ? 'warn' : 'limit';
  else if ((worst?.percent ?? 0) >= softPercent) status = 'warn';
  return {
    active,
    periodType,
    costUnknown: Math.max(0, Number(usage.costUnknown) || 0),
    metrics,
    percent: worst?.percent ?? null,
    status,
    worst,
    exhausted,
  };
}

/**
 * 告警决策：返回 soft / hard（含最差指标）或 null。
 * 全局执行关闭时不告警。每个周期每类告警由计数表时间戳去重。
 */
export function budgetAlertLevel(
  budget: unknown,
  usage: AiBudgetUsage | undefined,
  { enforcement = true, tokenBudget = true }: { enforcement?: unknown; tokenBudget?: unknown } = {},
): (AiBudgetWorst & { level: string }) | null {
  if (!enforcement) return null;
  const evaluated = evaluateBudgetUsage(budget, usage, { enforcement, tokenBudget });
  if (!evaluated.active || !evaluated.worst) return null;
  if (evaluated.exhausted) return { level: 'hard', ...evaluated.worst };
  const soft =
    Number((budget as AiBudgetValue | null | undefined)?.softPercent) ||
    AI_BUDGET_DEFAULT_SOFT_PERCENT;
  if ((evaluated.worst.percent ?? 0) >= soft) {
    return { level: 'soft', ...evaluated.worst };
  }
  return null;
}

export function formatBudgetNumber(value: unknown) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  if (Number.isInteger(number)) return String(number);
  return number.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

export function formatBudgetPercent(percent: unknown) {
  if (percent === null || percent === undefined || !Number.isFinite(Number(percent))) {
    return '';
  }
  return `${Math.round(Number(percent) * 10) / 10}%`;
}

/** 北京时间展示：YYYY-MM-DD HH:mm。 */
export function formatBeijingTime(value: string | number = Date.now()) {
  const parts = beijingParts(typeof value === 'number' ? value : Date.parse(value) || 0);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}`;
}
