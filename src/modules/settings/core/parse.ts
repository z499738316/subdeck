// 设置解析 helper（S6-6b-1 自 src/settings.js 搬入；B3a 去掉 db 依赖，保持纯函数）。
import {
  FILING_NUMBER_MAX_LENGTH,
  LOG_RETENTION_DAYS_MAX,
  LOG_RETENTION_DAYS_MIN,
} from './constants.js';

/** 解析保留天数：只接受 7-365 的整数字面量（允许首尾空白），其余返回 null。 */
export function parseLogRetentionDays(raw: unknown): number | null {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) return null;
  if (parsed < LOG_RETENTION_DAYS_MIN || parsed > LOG_RETENTION_DAYS_MAX) return null;
  return parsed;
}

/** 解析非负整数字面量（允许首尾空白）；空值、小数、负数、超出安全整数范围返回 null。 */
export function parseThinkingThreshold(raw: unknown): number | null {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function parseBoundedInt(raw: unknown, min: number, max: number): number | null {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function readBooleanSetting<T>(raw: unknown, fallback: T): boolean | T {
  const value = String(raw ?? '').trim();
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return fallback;
}

/** 严格解析保留策略：只接受整数（数字或十进制整数字符串），越界/空返回 null。 */
export function parseRetentionValue(raw: unknown, min: number, max: number): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= min && raw <= max ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function normalizeFilingNumber(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, FILING_NUMBER_MAX_LENGTH);
}
