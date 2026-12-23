/*
 * 聚合访问密钥的纯规则：名称/备注/自定义值/配额校验、掩码与视图字段。
 * 不接触数据库、日志或网络；错误用 HttpError 字段级返回，不含任何密钥值。
 */
import { HttpError } from '../../../../infra/errors.js';
import type { SqlRow } from '../../../../types/db.js';
import type { AiBudgetValue } from '../../../../types/ai.js';
import { parseKeyBudget } from './budget.js';

export const ACCESS_KEY_MAX = 20;
export const ACCESS_KEY_NAME_MAX = 40;
export const ACCESS_KEY_REMARK_MAX = 120;
export const ACCESS_KEY_VALUE_MIN = 16;
export const ACCESS_KEY_VALUE_MAX = 128;
export const DEFAULT_KEY_NAME = '默认密钥';

export type QuotaKey = 'rpm' | 'tpm' | 'concurrency';

export interface QuotaValue {
  enabled: boolean;
  rpm: number | null;
  tpm: number | null;
  concurrency: number | null;
}

export interface QuotaInput {
  enabled?: unknown;
  rpm?: unknown;
  tpm?: unknown;
  concurrency?: unknown;
}

export interface AccessKeyRow extends SqlRow {
  id: number;
  aggregate_id: number;
  name: string;
  remark: string;
  key_cipher: string;
  key_hint: string;
  key_digest: string;
  enabled: number;
  is_legacy: number;
  last_used_at: string | null;
  request_count: number;
  quota_enabled: number;
  quota_rpm: number | null;
  quota_tpm: number | null;
  quota_concurrency: number | null;
  budget_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccessKeyView {
  id: number;
  name: string;
  remark: string;
  mask: string;
  enabled: boolean;
  isLegacy: boolean;
  lastUsedAt: unknown;
  requestCount: number;
  createdAt: unknown;
  quota: QuotaValue | null;
  budget: AiBudgetValue | null;
}

interface QuotaLimit {
  min: number;
  max: number;
}

export const QUOTA_LIMITS: Readonly<Record<QuotaKey, Readonly<QuotaLimit>>> = Object.freeze({
  rpm: Object.freeze({ min: 1, max: 10_000 }),
  tpm: Object.freeze({ min: 1, max: 100_000_000 }),
  concurrency: Object.freeze({ min: 1, max: 1_000 }),
});

export const DEFAULT_QUOTA = Object.freeze({ rpm: 60, tpm: 200_000, concurrency: 4 });

const CONTROL_PATTERN = /[\p{Cc}\p{Cf}]/u;
const PRINTABLE_VALUE = /^[\x21-\x7e]+$/;

export function fieldError(path: string, message: string, status = 422): never {
  throw new HttpError(status, '请求参数校验未通过', {
    code: status === 409 ? 'conflict' : 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

/** 掩码最多暴露末 4 位；短密钥只显示 ****，长密钥才允许前 4 + 末 4。 */
export function maskSecret(value: unknown): string {
  const text = String(value ?? '');
  if (text.length <= 8) return '****';
  const tail = text.slice(-4);
  if (text.length <= 24) return `****${tail}`;
  return `${text.slice(0, 4)}****${tail}`;
}

export function cleanKeyName(value: unknown): string {
  return String(value ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, ACCESS_KEY_NAME_MAX);
}

export function validateName(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  const name = raw.trim();
  if (!name) fieldError('body.name', '名称不能为空');
  if (CONTROL_PATTERN.test(name)) fieldError('body.name', '名称不能包含控制字符');
  if (Array.from(name).length > ACCESS_KEY_NAME_MAX)
    fieldError('body.name', `名称需为 1–${ACCESS_KEY_NAME_MAX} 个字符`);
  return name;
}

export function validateRemark(value: unknown): string {
  if (value === undefined || value === null) return '';
  const remark = String(value);
  if (CONTROL_PATTERN.test(remark)) fieldError('body.remark', '备注不能包含控制字符');
  if (Array.from(remark).length > ACCESS_KEY_REMARK_MAX)
    fieldError('body.remark', `备注不能超过 ${ACCESS_KEY_REMARK_MAX} 个字符`);
  return remark.trim();
}

/** 自定义密钥值：可打印 ASCII、无空白/C0、16–128 字符；留空表示服务端生成。 */
export function validateValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  const text = String(value);
  if (
    !PRINTABLE_VALUE.test(text) ||
    text.length < ACCESS_KEY_VALUE_MIN ||
    text.length > ACCESS_KEY_VALUE_MAX
  )
    fieldError(
      'body.value',
      `密钥需为 ${ACCESS_KEY_VALUE_MIN}–${ACCESS_KEY_VALUE_MAX} 个可打印字符`,
    );
  return text;
}

function quotaInt(value: unknown, key: QuotaKey): number | null {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) fieldError(`body.quota.${key}`, quotaMessage(key));
  const number = Number(text);
  const limit = QUOTA_LIMITS[key];
  if (!Number.isSafeInteger(number) || number < limit.min || number > limit.max)
    fieldError(`body.quota.${key}`, quotaMessage(key));
  return number;
}

function quotaMessage(key: QuotaKey): string {
  const limit = QUOTA_LIMITS[key];
  const label = key === 'rpm' ? 'RPM' : key === 'tpm' ? 'TPM' : '并发';
  return `${label} 需为 ${limit.min}–${limit.max} 的整数`;
}

/**
 * 配额输入归一：开启时至少一项非空；关闭时不校验三项但保留能解析的数值。
 * 返回 { enabled, rpm, tpm, concurrency }。
 */
export function normalizeQuota(
  input: QuotaInput | null | undefined,
  { aggregateKind, required = false }: { aggregateKind?: unknown; required?: boolean } = {},
): QuotaValue {
  if (input === undefined || input === null) {
    if (required) fieldError('body.quota', '只有 AI 聚合支持密钥配额');
    return { enabled: false, rpm: null, tpm: null, concurrency: null };
  }
  if (typeof input !== 'object' || Array.isArray(input)) fieldError('body.quota', '配额格式不正确');
  if (aggregateKind !== 'ai') fieldError('body.quota', '只有 AI 聚合支持密钥配额');
  const enabled = Boolean(input.enabled);
  const rpm = enabled ? quotaInt(input.rpm, 'rpm') : quotaFieldOrNull(input.rpm, 'rpm');
  const tpm = enabled ? quotaInt(input.tpm, 'tpm') : quotaFieldOrNull(input.tpm, 'tpm');
  const concurrency = enabled
    ? quotaInt(input.concurrency, 'concurrency')
    : quotaFieldOrNull(input.concurrency, 'concurrency');
  if (enabled && rpm === null && tpm === null && concurrency === null)
    fieldError('body.quota', '至少填写一项配额，或关闭配额');
  return { enabled, rpm, tpm, concurrency };
}

function quotaFieldOrNull(value: unknown, key: QuotaKey): number | null {
  try {
    return quotaInt(value, key);
  } catch {
    return null;
  }
}

/** 密钥视图：永不包含明文/密文；配额与预算只对 AI 聚合返回。 */
export function keyView(row: AccessKeyRow, aggregateKind: unknown): AccessKeyView {
  const isAi = aggregateKind === 'ai';
  const quota: QuotaValue | null = isAi
    ? {
        enabled: Boolean(row.quota_enabled),
        rpm: row.quota_rpm === null ? null : Number(row.quota_rpm),
        tpm: row.quota_tpm === null ? null : Number(row.quota_tpm),
        concurrency: row.quota_concurrency === null ? null : Number(row.quota_concurrency),
      }
    : null;
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    remark: String(row.remark || ''),
    mask: String(row.key_hint || ''),
    enabled: Boolean(row.enabled),
    isLegacy: Boolean(row.is_legacy),
    lastUsedAt: row.last_used_at || null,
    requestCount: Number(row.request_count) || 0,
    createdAt: row.created_at,
    quota,
    budget: isAi ? parseKeyBudget(row.budget_json) : null,
  };
}
