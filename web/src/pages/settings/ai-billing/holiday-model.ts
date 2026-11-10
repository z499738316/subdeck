import type { JsonObject } from '@/lib/api-types';
import { ApiError } from '@/lib/errors';

export const HOLIDAY_MAX_BYTES = 64 * 1024;
export const HOLIDAY_MIN_YEAR = 2000;
export const HOLIDAY_MAX_YEAR = 2100;
export const HOLIDAY_MAX_DATES_PER_YEAR = 400;

export interface HolidayErrorItem {
  message: string;
  index?: number;
  length?: number;
}

export interface HolidayYearError {
  code: string;
  host: string;
  httpStatus?: number;
  at: string;
  year?: number;
}

export interface HolidayYearRow {
  year: number;
  source: string;
  sourceLabel: string;
  status: string;
  holidays: number;
  workdays: number;
  fetchedAt: string;
  remoteCovered: boolean;
  lastError: HolidayYearError | null;
}

export interface HolidayRemote {
  enabled: boolean;
  refreshHours: number;
  lastManualRefreshAt: string;
  windowYears: number[];
  conflictYears: number[];
  lastAttempt: string;
  nextRefreshAt: string;
  lastError: HolidayYearError | null;
  rows: HolidayYearRow[];
}

export interface HolidayOverride {
  version: string;
  source: string;
  years: number[];
  yearsText: string;
}

export interface HolidayCalendar {
  builtin: { version: string; source: string; years: number[]; yearsText: string };
  overrides: HolidayOverride | null;
  remote: HolidayRemote;
  json: string;
  warnings: string[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value : '';
}

function num(source: Record<string, unknown>, key: string): number {
  const value = Number(source[key]);
  return Number.isFinite(value) ? value : 0;
}

function strArray(source: Record<string, unknown>, key: string): string[] {
  const value = source[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function numArray(source: Record<string, unknown>, key: string): number[] {
  const value = source[key];
  if (!Array.isArray(value)) return [];
  return value.map((item) => Number(item)).filter((item): item is number => Number.isInteger(item));
}

function readYearError(value: unknown): HolidayYearError | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const code = str(row, 'code');
  if (!code && !str(row, 'at') && !str(row, 'host')) return null;
  return {
    code,
    host: str(row, 'host'),
    httpStatus: num(row, 'httpStatus') || undefined,
    at: str(row, 'at'),
    year: Number.isInteger(Number(row.year)) ? Number(row.year) : undefined,
  };
}

function readYearRow(value: unknown): HolidayYearRow | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const year = Number(row.year);
  if (!Number.isInteger(year)) return null;
  return {
    year,
    source: str(row, 'source'),
    sourceLabel: str(row, 'sourceLabel') || str(row, 'source') || '—',
    status: str(row, 'status'),
    holidays: num(row, 'holidays'),
    workdays: num(row, 'workdays'),
    fetchedAt: str(row, 'fetchedAt'),
    remoteCovered: row.remoteCovered === true,
    lastError: readYearError(row.lastError),
  };
}

function readOverride(value: unknown): HolidayOverride | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  return {
    version: str(row, 'version'),
    source: str(row, 'source'),
    years: numArray(row, 'years'),
    yearsText: str(row, 'yearsText'),
  };
}

export function readHolidayCalendar(payload: JsonObject | null | undefined): HolidayCalendar {
  const root = asRecord(payload);
  const builtin = asRecord(root.builtin);
  const remote = asRecord(root.remote);
  const rowsRaw = Array.isArray(remote.years) ? remote.years : [];
  return {
    builtin: {
      version: str(builtin, 'version'),
      source: str(builtin, 'source'),
      years: numArray(builtin, 'years'),
      yearsText: str(builtin, 'yearsText'),
    },
    overrides: readOverride(root.overrides),
    remote: {
      enabled: remote.enabled === true,
      refreshHours: num(remote, 'refreshHours') || 24,
      lastManualRefreshAt: str(remote, 'lastManualRefreshAt'),
      windowYears: numArray(remote, 'windowYears'),
      conflictYears: numArray(remote, 'conflictYears'),
      lastAttempt: str(remote, 'lastAttempt'),
      nextRefreshAt: str(remote, 'nextRefreshAt'),
      lastError: readYearError(remote.lastError),
      rows: rowsRaw.map(readYearRow).filter((row): row is HolidayYearRow => row !== null),
    },
    json: typeof root.json === 'string' ? root.json : '',
    warnings: strArray(root, 'warnings'),
  };
}

export const HOLIDAY_STATUS_META: Record<
  string,
  { label: string; tone: 'ok' | 'warn' | 'error' | 'idle' }
> = {
  fresh: { label: '新鲜', tone: 'ok' },
  stale: { label: '已过期', tone: 'warn' },
  not_published: { label: '未发布', tone: 'idle' },
  error: { label: '错误', tone: 'error' },
  conflict: { label: '冲突', tone: 'error' },
  builtin: { label: '内置', tone: 'idle' },
  manual: { label: '手动覆盖', tone: 'ok' },
  weekday: { label: '工作日回退', tone: 'idle' },
};

export function holidayStatusMeta(status: string) {
  return HOLIDAY_STATUS_META[status] ?? { label: status || '未知', tone: 'idle' as const };
}

export function holidayYearRange(years: number[]): string {
  const list = [...new Set(years.filter(Number.isInteger))].sort((a, b) => a - b);
  if (!list.length) return '—';
  if (list.length === 1) return String(list[0]);
  const contiguous = list.every((year, index) => index === 0 || year === list[index - 1] + 1);
  return contiguous ? `${list[0]}–${list[list.length - 1]}` : list.join('、');
}

export function holidayByteText(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

export function holidayJsonBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function dateError(yearKey: string, kind: string, index: number, text: string): HolidayErrorItem {
  return { message: `years.${yearKey}.${kind}[${index}]「${text}」不是有效的 YYYY-MM-DD 日期` };
}

function validateYearValue(yearKey: string, value: unknown): HolidayErrorItem[] {
  const year = Number(yearKey);
  if (
    !/^\d{4}$/.test(yearKey) ||
    !Number.isInteger(year) ||
    year < HOLIDAY_MIN_YEAR ||
    year > HOLIDAY_MAX_YEAR
  ) {
    return [{ message: `年份「${yearKey}」超出 ${HOLIDAY_MIN_YEAR}–${HOLIDAY_MAX_YEAR} 范围` }];
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [{ message: `years.${yearKey} 必须是对象` }];
  }
  const row = value as Record<string, unknown>;
  const errors: HolidayErrorItem[] = [];
  for (const kind of ['holidays', 'workdays']) {
    const list = row[kind];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      errors.push({ message: `years.${yearKey}.${kind} 必须是日期数组` });
      continue;
    }
    if (list.length > HOLIDAY_MAX_DATES_PER_YEAR) {
      errors.push({
        message: `years.${yearKey}.${kind} 共 ${list.length} 个日期，超过每年 ${HOLIDAY_MAX_DATES_PER_YEAR} 个上限`,
      });
    }
    list.forEach((item, index) => {
      if (typeof item !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item)) {
        errors.push(dateError(yearKey, kind, index, String(item)));
        return;
      }
      const parsed = new Date(`${item}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== item) {
        errors.push(dateError(yearKey, kind, index, item));
      }
    });
  }
  return errors;
}

export type HolidayDraftResult =
  { ok: true } | { ok: false; title: string; errors: HolidayErrorItem[] };

export function validateHolidayDraft(text: string): HolidayDraftResult {
  const bytes = holidayJsonBytes(text);
  if (bytes > HOLIDAY_MAX_BYTES) {
    return {
      ok: false,
      title: 'JSON 校验失败',
      errors: [{ message: `覆盖数据不能超过 64 KB（当前 ${holidayByteText(bytes)}）` }],
    };
  }
  if (!text.trim()) return { ok: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      title: 'JSON 校验失败',
      errors: [{ message: `JSON 格式错误：${message}` }],
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, title: 'JSON 校验失败', errors: [{ message: '顶层必须是 JSON 对象' }] };
  }
  const root = parsed as Record<string, unknown>;
  if (root.version !== undefined && typeof root.version !== 'string') {
    return { ok: false, title: 'JSON 校验失败', errors: [{ message: 'version 必须是字符串' }] };
  }
  if (root.source !== undefined && typeof root.source !== 'string') {
    return { ok: false, title: 'JSON 校验失败', errors: [{ message: 'source 必须是字符串' }] };
  }
  if (root.years === undefined) return { ok: true };
  if (!root.years || typeof root.years !== 'object' || Array.isArray(root.years)) {
    return { ok: false, title: 'JSON 校验失败', errors: [{ message: 'years 必须是对象' }] };
  }
  const errors = Object.entries(root.years as Record<string, unknown>).flatMap(([key, value]) =>
    validateYearValue(key, value),
  );
  return errors.length ? { ok: false, title: 'JSON 校验失败', errors } : { ok: true };
}

export function holidayErrorItems(error: unknown): HolidayErrorItem[] {
  if (!(error instanceof ApiError)) return [];
  const data = error.data;
  if (!data || typeof data !== 'object') return [];
  const payload = (data as Record<string, unknown>).error;
  if (!payload || typeof payload !== 'object') return [];
  const raw = (payload as Record<string, unknown>).errors;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item): HolidayErrorItem | null => {
      if (typeof item === 'string') return { message: item };
      if (item && typeof item === 'object') {
        const row = item as Record<string, unknown>;
        const message = typeof row.message === 'string' ? row.message : '';
        if (!message) return null;
        return {
          message,
          index: Number.isInteger(Number(row.index)) ? Number(row.index) : undefined,
          length: Number.isInteger(Number(row.length)) ? Number(row.length) : undefined,
        };
      }
      return null;
    })
    .filter((item): item is HolidayErrorItem => item !== null);
}
