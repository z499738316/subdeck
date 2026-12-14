/*
 * 聚合访问密钥的纯函数模型（02 §7.2）：字段规则、默认值、配额校验与摘要、默认标记。
 * 不依赖 React/请求，组件与单测共用，避免两套校验。
 */
import type { AggregateKeyQuota, AggregateKeyView, FieldError } from '@/lib/contracts/generated';
import { formatNumber } from '@/lib/format';

export const KEY_NAME_MAX = 40;
export const KEY_REMARK_MAX = 120;
export const KEY_VALUE_MIN = 16;
export const KEY_VALUE_MAX = 128;
export const KEY_MAX_COUNT = 20;
/** 名称/备注不允许控制字符（含换行、制表符）。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符

export const QUOTA_DEFAULTS = { rpm: '60', tpm: '200000', concurrency: '4' } as const;
export const QUOTA_LIMITS = {
  rpm: { min: 1, max: 10_000, label: 'RPM', prefix: 'RPM ' },
  tpm: { min: 1, max: 100_000_000, label: 'TPM', prefix: 'TPM ' },
  concurrency: { min: 1, max: 1_000, label: '并发', prefix: '并发' },
} as const;

export type QuotaField = keyof typeof QUOTA_LIMITS;

export interface KeyQuotaForm {
  enabled: boolean;
  rpm: string;
  tpm: string;
  concurrency: string;
}

export interface KeyFormValues {
  name: string;
  remark: string;
  value: string;
  quota: KeyQuotaForm;
}

export interface KeyFormErrors {
  name?: string;
  remark?: string;
  value?: string;
  quota?: string;
  rpm?: string;
  tpm?: string;
  concurrency?: string;
}

export function emptyQuotaForm(): KeyQuotaForm {
  return { enabled: false, rpm: '', tpm: '', concurrency: '' };
}

export function emptyKeyForm(): KeyFormValues {
  return { name: '', remark: '', value: '', quota: emptyQuotaForm() };
}

function quotaText(value: number | null): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

/** 已保存配额 → 表单；quota 为 null 视为关闭且留空。 */
export function quotaFormFromView(quota: AggregateKeyQuota | null): KeyQuotaForm {
  if (!quota) return emptyQuotaForm();
  return {
    enabled: quota.enabled === true,
    rpm: quotaText(quota.rpm),
    tpm: quotaText(quota.tpm),
    concurrency: quotaText(quota.concurrency),
  };
}

function quotaFormEmpty(quota: KeyQuotaForm): boolean {
  return !quota.rpm.trim() && !quota.tpm.trim() && !quota.concurrency.trim();
}

/** 开启且三项全空时填默认 60/200000/4；已有值不覆盖，关闭时保留值（02 §2.7）。 */
export function applyQuotaEnabled(quota: KeyQuotaForm, enabled: boolean): KeyQuotaForm {
  if (!enabled) return { ...quota, enabled: false };
  if (!quotaFormEmpty(quota)) return { ...quota, enabled: true };
  return { enabled: true, ...QUOTA_DEFAULTS };
}

export function quotaPayload(quota: KeyQuotaForm): AggregateKeyQuota {
  const parse = (raw: string): number | null => {
    const text = raw.trim();
    return text ? Number(text) : null;
  };
  return {
    enabled: quota.enabled,
    // 关闭时保留已填数值（服务端同样保留）；只停止检查与计数。
    rpm: parse(quota.rpm),
    tpm: parse(quota.tpm),
    concurrency: parse(quota.concurrency),
  };
}

/** 列表摘要：配额关 / RPM 60 · TPM 200,000 · 并发 4；留空维度显示「不限」。 */
export function quotaSummary(quota: AggregateKeyQuota | null): string {
  if (!quota || !quota.enabled) return '配额关';
  const text = (value: number | null) =>
    typeof value === 'number' && Number.isFinite(value) ? formatNumber(value) : '不限';
  return `RPM ${text(quota.rpm)} · TPM ${text(quota.tpm)} · 并发 ${text(quota.concurrency)}`;
}

/** 单字段配额校验：留空合法；其余必须是范围内整数（不用 Number 判空，避免 1e3/0x10 通过）。 */
export function quotaFieldError(field: QuotaField, raw: string): string | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const limit = QUOTA_LIMITS[field];
  const range = `${limit.min}–${limit.max}`;
  if (!/^\d+$/.test(text)) return `${limit.prefix}需为 ${range} 的整数`;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < limit.min || value > limit.max) {
    return `${limit.prefix}需为 ${range} 的整数`;
  }
  return undefined;
}

/** 配额整体校验：关闭时不校验三项；开启时至少一项非空。 */
export function validateKeyQuota(quota: KeyQuotaForm): KeyFormErrors {
  if (!quota.enabled) return {};
  const errors: KeyFormErrors = {};
  const rpm = quotaFieldError('rpm', quota.rpm);
  if (rpm) errors.rpm = rpm;
  const tpm = quotaFieldError('tpm', quota.tpm);
  if (tpm) errors.tpm = tpm;
  const concurrency = quotaFieldError('concurrency', quota.concurrency);
  if (concurrency) errors.concurrency = concurrency;
  if (quotaFormEmpty(quota)) errors.quota = '至少填写一项配额，或关闭配额';
  return errors;
}

export function keyNameError(
  name: string,
  names: string[],
  excludeName?: string,
): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return '名称不能为空';
  if (Array.from(trimmed).length > KEY_NAME_MAX) return `名称需为 1–${KEY_NAME_MAX} 个字符`;
  if (CONTROL_CHARS.test(name)) return '名称不能包含控制字符';
  const lowered = trimmed.toLowerCase();
  const exclude = (excludeName ?? '').trim().toLowerCase();
  const duplicated = names.some((item) => {
    const other = item.trim().toLowerCase();
    return other === lowered && other !== exclude;
  });
  return duplicated ? '同名密钥已存在' : undefined;
}

export function keyRemarkError(remark: string): string | undefined {
  if (CONTROL_CHARS.test(remark)) return '备注不能包含控制字符';
  if (Array.from(remark.trim()).length > KEY_REMARK_MAX) {
    return `备注不能超过 ${KEY_REMARK_MAX} 个字符`;
  }
  return undefined;
}

export function keyValueError(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const length = Array.from(trimmed).length;
  if (length < KEY_VALUE_MIN || length > KEY_VALUE_MAX) {
    return `密钥需为 ${KEY_VALUE_MIN}–${KEY_VALUE_MAX} 个字符`;
  }
  return undefined;
}

export interface KeyFormOptions {
  names: string[];
  /** 编辑时排除自身名称。 */
  excludeName?: string;
  /** 仅 AI 聚合校验配额。 */
  isAi: boolean;
}

export function validateKeyForm(values: KeyFormValues, options: KeyFormOptions): KeyFormErrors {
  const errors: KeyFormErrors = {};
  const name = keyNameError(values.name, options.names, options.excludeName);
  if (name) errors.name = name;
  const remark = keyRemarkError(values.remark);
  if (remark) errors.remark = remark;
  const value = keyValueError(values.value);
  if (value) errors.value = value;
  if (options.isAi) Object.assign(errors, validateKeyQuota(values.quota));
  return errors;
}

/** 服务端 fieldErrors path → 表单字段；未知 path 由调用方降级为表单级错误。 */
export function mapKeyFieldErrors(fieldErrors: FieldError[]): KeyFormErrors {
  const errors: KeyFormErrors = {};
  for (const item of fieldErrors) {
    if (item.path === 'body.name') errors.name = item.message;
    else if (item.path === 'body.remark') errors.remark = item.message;
    else if (item.path === 'body.value') errors.value = item.message;
    else if (item.path === 'body.quota') errors.quota = item.message;
    else if (item.path === 'body.quota.rpm') errors.rpm = item.message;
    else if (item.path === 'body.quota.tpm') errors.tpm = item.message;
    else if (item.path === 'body.quota.concurrency') errors.concurrency = item.message;
  }
  return errors;
}

export function firstEnabledKeyId(keys: AggregateKeyView[]): number | null {
  const found = keys.find((item) => item.enabled);
  return found ? found.id : null;
}

/** 「卡片默认」只标第一枚启用密钥；不新增按钮、不进 Tab。 */
export function isCardDefaultKey(keys: AggregateKeyView[], key: AggregateKeyView): boolean {
  return key.enabled && firstEnabledKeyId(keys) === key.id;
}

export function keyDisplayName(key: AggregateKeyView): string {
  return key.name || '未命名密钥';
}
