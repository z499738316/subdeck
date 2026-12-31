/*
 * 密钥限额提案域共享读取与差异计算（Phase 4 批 4，06-decision-02 三）：
 * - 自有 SQL 只读白名单列（不读密钥值 / 掩码 / 名称 / 备注列，不读聚合地址列）；
 * - 预算 / 配额校验复用既有服务层纯校验函数（只取固定文案，不取字段路径）；
 * - 差异只含数值 / 布尔 / 枚举（≤11 字段）；指纹为白名单列稳定摘要。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { budgetHasConfig } from '../../../shared/ai/budget-config.js';
import { isPlainObject } from '../../../shared/object.js';
import { normalizeQuota, type QuotaValue } from '../../b3b/aggregates/access-keys/model.js';
import { parseKeyBudget, validateKeyBudget } from '../../b3b/aggregates/access-keys/budget.js';
import { contentFingerprint } from './audit.js';
import { BUDGET_WRITE_REJECT } from './domain-budget-common.js';
import type { DryRunResult } from './executors.js';

export interface KeyBudgetRow {
  id: number;
  aggregate_id: number;
  enabled: number;
  quota_enabled: number;
  quota_rpm: number | null;
  quota_tpm: number | null;
  quota_concurrency: number | null;
  budget_json: string | null;
  updated_at: string;
}

export interface KeyLimitsView {
  budgetEnabled: boolean;
  dailyTokens: number | null;
  monthlyTokens: number | null;
  dailyCost: number | null;
  monthlyCost: number | null;
  softPercent: number;
  hardAction: string;
  quotaEnabled: boolean;
  rpm: number | null;
  tpm: number | null;
  concurrency: number | null;
}

export interface KeyLimitsChange {
  field: string;
  from: unknown;
  to: unknown;
}

export const KEY_LIMITS_SQL = `SELECT id, aggregate_id, enabled, quota_enabled, quota_rpm, quota_tpm,
  quota_concurrency, budget_json, updated_at
  FROM aggregate_access_keys WHERE id = ?`;

export function readKeyRowById(db: PlatformDatabase, accessId: number): KeyBudgetRow | null {
  const row = db.prepare(KEY_LIMITS_SQL).get(Number(accessId)) as KeyBudgetRow | undefined;
  return row ?? null;
}

const DEFAULT_VIEW: KeyLimitsView = Object.freeze({
  budgetEnabled: false,
  dailyTokens: null,
  monthlyTokens: null,
  dailyCost: null,
  monthlyCost: null,
  softPercent: 80,
  hardAction: 'reject',
  quotaEnabled: false,
  rpm: null,
  tpm: null,
  concurrency: null,
});

function budgetViewOf(row: KeyBudgetRow): Partial<KeyLimitsView> {
  const budget = parseKeyBudget(row.budget_json);
  if (!budget) return {};
  return {
    budgetEnabled: Boolean(budget.enabled),
    dailyTokens: budget.dailyTokens,
    monthlyTokens: budget.monthlyTokens,
    dailyCost: budget.dailyCost,
    monthlyCost: budget.monthlyCost,
    softPercent: budget.softPercent,
    hardAction: budget.hardAction,
  };
}

function quotaViewOf(row: KeyBudgetRow): Partial<KeyLimitsView> {
  return {
    quotaEnabled: Boolean(row.quota_enabled),
    rpm: row.quota_rpm === null ? null : Number(row.quota_rpm),
    tpm: row.quota_tpm === null ? null : Number(row.quota_tpm),
    concurrency: row.quota_concurrency === null ? null : Number(row.quota_concurrency),
  };
}

export function keyLimitsViewOf(row: KeyBudgetRow): KeyLimitsView {
  return { ...DEFAULT_VIEW, ...budgetViewOf(row), ...quotaViewOf(row) };
}

/** 密钥两件目标指纹：白名单列稳定摘要（预算归一值 + 配额四项 + 启用状态 + 归属聚合）。 */
export function keyFingerprintOf(row: KeyBudgetRow): string {
  const budget = parseKeyBudget(row.budget_json);
  return contentFingerprint({
    aggregateId: Number(row.aggregate_id),
    enabled: Number(row.enabled) === 1,
    budget: budgetHasConfig(budget) ? budget : null,
    quotaEnabled: Number(row.quota_enabled) === 1,
    rpm: row.quota_rpm === null ? null : Number(row.quota_rpm),
    tpm: row.quota_tpm === null ? null : Number(row.quota_tpm),
    concurrency: row.quota_concurrency === null ? null : Number(row.quota_concurrency),
  });
}

function fieldMessages(err: unknown): string[] {
  const extra = (err as { extra?: { fieldErrors?: unknown } } | null | undefined)?.extra;
  const list = Array.isArray(extra?.fieldErrors) ? (extra?.fieldErrors as unknown[]) : [];
  const messages: string[] = [];
  for (const item of list) {
    const message = isPlainObject(item) ? item.message : undefined;
    if (typeof message === 'string' && message && !messages.includes(message)) {
      messages.push(message);
    }
  }
  return messages;
}

function validationFailure(err: unknown): string[] {
  const messages = fieldMessages(err);
  return messages.length ? messages : [BUDGET_WRITE_REJECT.budgetOrQuota];
}

interface DerivedBudget {
  value: ReturnType<typeof parseKeyBudget>;
  view: Partial<KeyLimitsView>;
}

function deriveBudget(budget: unknown): { error?: string[]; applied?: DerivedBudget } {
  if (!isPlainObject(budget) || typeof budget.enabled !== 'boolean') {
    return { error: [BUDGET_WRITE_REJECT.budgetEnabledRequired] };
  }
  try {
    const result = validateKeyBudget(budget, { aggregateKind: 'ai' });
    const value = result.value;
    if (!value) {
      return {
        applied: {
          value: null,
          view: {
            budgetEnabled: false,
            dailyTokens: null,
            monthlyTokens: null,
            dailyCost: null,
            monthlyCost: null,
            softPercent: 80,
            hardAction: 'reject',
          },
        },
      };
    }
    return {
      applied: {
        value,
        view: {
          budgetEnabled: Boolean(value.enabled),
          dailyTokens: value.dailyTokens,
          monthlyTokens: value.monthlyTokens,
          dailyCost: value.dailyCost,
          monthlyCost: value.monthlyCost,
          softPercent: value.softPercent,
          hardAction: value.hardAction,
        },
      },
    };
  } catch (err) {
    return { error: validationFailure(err) };
  }
}

function deriveQuota(quota: unknown): { error?: string[]; value?: QuotaValue } {
  if (!isPlainObject(quota) || typeof quota.enabled !== 'boolean') {
    return { error: [BUDGET_WRITE_REJECT.quotaEnabledRequired] };
  }
  try {
    return { value: normalizeQuota(quota, { aggregateKind: 'ai' }) };
  } catch (err) {
    return { error: validationFailure(err) };
  }
}

const FIELD_ORDER: ReadonlyArray<{
  field: keyof KeyLimitsView;
  label: string;
  group: 'budget' | 'quota';
}> = [
  { field: 'budgetEnabled', label: '限额开关', group: 'budget' },
  { field: 'dailyTokens', label: '日用量', group: 'budget' },
  { field: 'monthlyTokens', label: '月用量', group: 'budget' },
  { field: 'dailyCost', label: '日费用', group: 'budget' },
  { field: 'monthlyCost', label: '月费用', group: 'budget' },
  { field: 'softPercent', label: '软阈值', group: 'budget' },
  { field: 'hardAction', label: '硬限额动作', group: 'budget' },
  { field: 'quotaEnabled', label: '配额开关', group: 'quota' },
  { field: 'rpm', label: '每分钟请求', group: 'quota' },
  { field: 'tpm', label: '每分钟用量', group: 'quota' },
  { field: 'concurrency', label: '并发', group: 'quota' },
];

export function fieldLabelOf(field: string): string {
  return FIELD_ORDER.find((item) => item.field === field)?.label ?? field;
}

export interface KeyLimitsDerived {
  ok: boolean;
  errors?: string[];
  before?: KeyLimitsView;
  after?: KeyLimitsView;
  changes?: KeyLimitsChange[];
  changedGroups?: Array<'budget' | 'quota'>;
  budgetValue?: ReturnType<typeof parseKeyBudget>;
  quotaValue?: QuotaValue;
}

export function deriveKeyLimits(row: KeyBudgetRow, body: unknown): KeyLimitsDerived {
  const source = isPlainObject(body) ? body : {};
  const hasBudget = source.budget !== undefined;
  const hasQuota = source.quota !== undefined;
  if (!hasBudget && !hasQuota) return { ok: false, errors: [BUDGET_WRITE_REJECT.budgetOrQuota] };
  const before = keyLimitsViewOf(row);
  const after: KeyLimitsView = { ...before };
  let budgetValue: ReturnType<typeof parseKeyBudget> | undefined;
  let quotaValue: QuotaValue | undefined;
  if (hasBudget) {
    const derived = deriveBudget(source.budget);
    if (derived.error) return { ok: false, errors: derived.error };
    budgetValue = derived.applied?.value ?? null;
    Object.assign(after, derived.applied?.view ?? {});
  }
  if (hasQuota) {
    const derived = deriveQuota(source.quota);
    if (derived.error) return { ok: false, errors: derived.error };
    quotaValue = derived.value;
    Object.assign(after, {
      quotaEnabled: Boolean(quotaValue?.enabled),
      rpm: quotaValue?.rpm ?? null,
      tpm: quotaValue?.tpm ?? null,
      concurrency: quotaValue?.concurrency ?? null,
    });
  }
  const changes: KeyLimitsChange[] = [];
  const groups = new Set<'budget' | 'quota'>();
  for (const item of FIELD_ORDER) {
    const from = before[item.field];
    const to = after[item.field];
    if (from === to) continue;
    changes.push({ field: item.field, from, to });
    groups.add(item.group);
  }
  return {
    ok: true,
    before,
    after,
    changes,
    changedGroups: [...groups],
    ...(hasBudget ? { budgetValue } : {}),
    ...(hasQuota ? { quotaValue } : {}),
  };
}

export function keyDiffOf(before: KeyLimitsView, after: KeyLimitsView, changes: KeyLimitsChange[]) {
  return { before, after, changes };
}

export function failureDryRun(message: string): DryRunResult {
  return { ok: false, errors: [message] };
}
