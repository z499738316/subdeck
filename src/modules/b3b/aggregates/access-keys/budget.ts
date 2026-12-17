/*
 * 访问密钥级费用/用量限额：仅 AI 聚合可用，字段与归一规则复用共享预算模块。
 * 输入校验严格拒绝非对象/未知字段/布尔/十六进制/指数/负数/超上限/超 6 位小数；
 * 错误只返回字段 path 与固定文案，不回显提交原值。
 */
import { HttpError } from '../../../../infra/errors.js';
import {
  AI_BUDGET_COST_MAX,
  AI_BUDGET_TOKEN_MAX,
  budgetHasConfig,
  normalizeAiBudget,
  parseAiBudget,
  serializeAiBudget,
} from '../../../../shared/ai/budget-config.js';
import type { AiBudgetValue } from '../../../../types/ai.js';

const TOKEN_KEYS = ['dailyTokens', 'monthlyTokens'] as const;
const COST_KEYS = ['dailyCost', 'monthlyCost'] as const;
const LIMIT_KEYS = [...TOKEN_KEYS, ...COST_KEYS] as const;
const BUDGET_KEYS = new Set<string>(['enabled', ...LIMIT_KEYS, 'softPercent', 'hardAction']);
const MAX_FIELD_ERRORS = 20;

const MESSAGES = Object.freeze({
  nonAi: '只有 AI 聚合支持密钥限额',
  notObject: '预算配置必须是对象',
  unknownField: '不支持的预算字段',
  atLeastOne: '开启密钥限额时至少填写一项限额',
  token: `Token 限额必须是 0–${AI_BUDGET_TOKEN_MAX} 的整数`,
  cost: `费用限额必须是 0–${AI_BUDGET_COST_MAX} 的数字`,
  costDecimals: '费用限额最多 6 位小数',
  softPercent: '软阈值必须是 50–95 的整数',
  hardAction: '硬限额动作必须是 reject 或 warn',
});

export interface BudgetFieldError {
  path: string;
  message: string;
}

/** undefined = 请求未提交该字段（保持现状）；provided 且 value=null 表示清除/无有效配置。 */
export interface KeyBudgetInput {
  provided: boolean;
  value: AiBudgetValue | null;
}

interface BudgetFieldsResult {
  errors: BudgetFieldError[];
  value: AiBudgetValue;
}

function budgetValidationError(errors: BudgetFieldError[]): never {
  throw new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: errors.slice(0, MAX_FIELD_ERRORS),
  });
}

function isBlankLimit(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
  );
}

function unknownFieldErrors(raw: Record<string, unknown>): BudgetFieldError[] {
  const errors: BudgetFieldError[] = [];
  for (const key of Object.keys(raw)) {
    if (BUDGET_KEYS.has(key)) continue;
    errors.push({
      path: `body.budget.${String(key).slice(0, 120)}`,
      message: MESSAGES.unknownField,
    });
  }
  return errors;
}

function mapBudgetError(detail: { field?: unknown; message?: unknown }): BudgetFieldError | null {
  const field = String(detail.field || '').replace(/^ai\.budget\./, '');
  if (field === 'dailyTokens' || field === 'monthlyTokens') {
    return { path: `body.budget.${field}`, message: MESSAGES.token };
  }
  if (field === 'dailyCost' || field === 'monthlyCost') {
    const decimals = String(detail.message || '').includes('最多 6 位小数');
    return {
      path: `body.budget.${field}`,
      message: decimals ? MESSAGES.costDecimals : MESSAGES.cost,
    };
  }
  if (field === 'softPercent')
    return { path: 'body.budget.softPercent', message: MESSAGES.softPercent };
  if (field === 'hardAction')
    return { path: 'body.budget.hardAction', message: MESSAGES.hardAction };
  return null;
}

function mapBudgetErrors(
  details: Array<{ field?: unknown; message?: unknown }>,
): BudgetFieldError[] {
  const errors: BudgetFieldError[] = [];
  for (const detail of details) {
    const mapped = mapBudgetError(detail);
    if (mapped) errors.push(mapped);
  }
  return errors;
}

/**
 * 纯字段校验（不抛错）：未知字段、共享严格归一与「开启时至少一项」一次返回全部错误。
 * 顶层非对象/非 AI 由 validateKeyBudget 负责。
 */
export function normalizeKeyBudgetFields(raw: Record<string, unknown>): BudgetFieldsResult {
  const errors = unknownFieldErrors(raw);
  const normalized = normalizeAiBudget(raw);
  errors.push(...mapBudgetErrors(normalized.errorDetails));
  if (normalized.value.enabled && LIMIT_KEYS.every((key) => isBlankLimit(raw[key]))) {
    errors.push({ path: 'body.budget', message: MESSAGES.atLeastOne });
  }
  return { errors, value: normalized.value };
}

/** 密钥创建/更新输入校验：非 AI 拒绝任何 budget 字段；null/{} 清除；对象严格归一。 */
export function validateKeyBudget(
  input: unknown,
  { aggregateKind }: { aggregateKind?: unknown } = {},
): KeyBudgetInput {
  if (input === undefined) return { provided: false, value: null };
  if (aggregateKind !== 'ai') {
    budgetValidationError([{ path: 'body.budget', message: MESSAGES.nonAi }]);
  }
  if (input === null) return { provided: true, value: null };
  if (typeof input !== 'object' || Array.isArray(input)) {
    budgetValidationError([{ path: 'body.budget', message: MESSAGES.notObject }]);
  }
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).length === 0) return { provided: true, value: null };
  const result = normalizeKeyBudgetFields(raw);
  if (result.errors.length) budgetValidationError(result.errors);
  return { provided: true, value: budgetHasConfig(result.value) ? result.value : null };
}

/** 读取已存储 JSON 文本：损坏/无有效配置返回 null；否则返回 7 键归一对象。 */
export function parseKeyBudget(text: unknown): AiBudgetValue | null {
  if (!text) return null;
  const value = parseAiBudget(text);
  return budgetHasConfig(value) ? value : null;
}

/** 持久化文本：无有效配置存 NULL；有效配置存 7 键归一 JSON 文本。 */
export function keyBudgetText(value: AiBudgetValue | null): string | null {
  if (!value || !budgetHasConfig(value)) return null;
  return serializeAiBudget(value) || null;
}

export function sameKeyBudget(left: AiBudgetValue | null, right: AiBudgetValue | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    Boolean(left.enabled) === Boolean(right.enabled) &&
    left.dailyTokens === right.dailyTokens &&
    left.monthlyTokens === right.monthlyTokens &&
    left.dailyCost === right.dailyCost &&
    left.monthlyCost === right.monthlyCost &&
    left.softPercent === right.softPercent &&
    left.hardAction === right.hardAction
  );
}
