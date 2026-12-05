/*
 * 模型级预算（P1a 1a）：只保存/回读/版本，不执行。
 * 字段与既有 AiBudget 一致；空字符串 = 未设置；表单用字符串，payload 用数字/null。
 */
/** 行预算（只保存/回读/版本，不执行）；字段与后端 normalizeAiBudget 一致。 */
export interface AiBudget {
  enabled: boolean;
  dailyTokens: number | null;
  monthlyTokens: number | null;
  dailyCost: number | null;
  monthlyCost: number | null;
  softPercent: number;
  hardAction: 'reject' | 'warn';
}

export const BUDGET_TOKEN_MAX = 1_000_000_000_000;
export const BUDGET_COST_MAX = 1_000_000_000;

export interface RowBudgetValues {
  enabled: boolean;
  dailyTokens: string;
  monthlyTokens: string;
  dailyCost: string;
  monthlyCost: string;
  softPercent: string;
  hardAction: 'reject' | 'warn';
}

export type RowBudgetErrors = Partial<Record<keyof RowBudgetValues, string>>;

export function emptyRowBudget(): RowBudgetValues {
  return {
    enabled: false,
    dailyTokens: '',
    monthlyTokens: '',
    dailyCost: '',
    monthlyCost: '',
    softPercent: '80',
    hardAction: 'reject',
  };
}

function numberText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : '';
}

export function readRowBudget(raw: unknown): RowBudgetValues {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyRowBudget();
  const source = raw as Partial<AiBudget> & Record<string, unknown>;
  return {
    enabled: source.enabled === true,
    dailyTokens: numberText(source.dailyTokens),
    monthlyTokens: numberText(source.monthlyTokens),
    dailyCost: numberText(source.dailyCost),
    monthlyCost: numberText(source.monthlyCost),
    softPercent: numberText(source.softPercent) || '80',
    hardAction: source.hardAction === 'warn' ? 'warn' : 'reject',
  };
}

/** 启用或任一上限/阈值非空 → 需要随模型保存；全空且未启用 = 未配置。 */
export function hasRowBudgetValues(values: RowBudgetValues): boolean {
  return Boolean(
    values.enabled ||
    values.dailyTokens.trim() ||
    values.monthlyTokens.trim() ||
    values.dailyCost.trim() ||
    values.monthlyCost.trim(),
  );
}

function optionalNumber(text: string): number | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function rowBudgetToPayload(values: RowBudgetValues): AiBudget {
  return {
    enabled: Boolean(values.enabled),
    dailyTokens: optionalNumber(values.dailyTokens),
    monthlyTokens: optionalNumber(values.monthlyTokens),
    dailyCost: optionalNumber(values.dailyCost),
    monthlyCost: optionalNumber(values.monthlyCost),
    softPercent: Number(values.softPercent) || 80,
    hardAction: values.hardAction === 'warn' ? 'warn' : 'reject',
  };
}

/** 与后端 normalizeAiBudget 同口径：只校验非空值；字段错误用于抽屉定位。 */
export function validateRowBudget(values: RowBudgetValues): RowBudgetErrors {
  const errors: RowBudgetErrors = {};
  for (const key of ['dailyTokens', 'monthlyTokens'] as const) {
    const text = String(values[key] ?? '').trim();
    if (!text) continue;
    const number = Number(text);
    if (!Number.isInteger(number) || number < 0 || number > BUDGET_TOKEN_MAX) {
      errors[key] = `Token 限额必须是 0–${BUDGET_TOKEN_MAX} 的整数`;
    }
  }
  for (const key of ['dailyCost', 'monthlyCost'] as const) {
    const text = String(values[key] ?? '').trim();
    if (!text) continue;
    const number = Number(text);
    const fraction = text.includes('.') ? (text.split('.')[1] ?? '') : '';
    if (!Number.isFinite(number) || number < 0 || number > BUDGET_COST_MAX) {
      errors[key] = `费用限额必须是 0–${BUDGET_COST_MAX} 的数字`;
    } else if (fraction.replace(/0+$/, '').length > 6) {
      errors[key] = '费用限额最多 6 位小数';
    }
  }
  const soft = String(values.softPercent ?? '').trim();
  if (soft) {
    const number = Number(soft);
    if (!Number.isInteger(number) || number < 50 || number > 95) {
      errors.softPercent = '软阈值必须是 50–95 的整数';
    }
  }
  if (values.hardAction !== 'reject' && values.hardAction !== 'warn') {
    errors.hardAction = '硬限额动作必须是 reject 或 warn';
  }
  return errors;
}
