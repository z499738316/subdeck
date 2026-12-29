/*
 * 产出时间窗口与分桶（Phase 3 批次 2）：
 * - 报表窗口：服务器本地时间的上一完整自然周期（日报 = 昨日 00:00–今日 00:00；
 *   周报 = 上周一 00:00–本周一 00:00；月报 = 上月 1 日 00:00–本月 1 日 00:00），
 *   与值班总结（triggers/digest.ts）口径一致；
 * - 读数窗口：1h → 5 分钟 × 12 点、24h → 1 小时 × 24 点、7d → 6 小时 × 28 点、
 *   30d → 1 天 × 30 点；按服务器本地时间对齐，最后一个桶为当前部分桶；
 * - 口径常量与格式化纯函数，无 IO。
 */
import type { OutputReportPeriod } from './report-types.js';

export const READINGS_RANGES = ['1h', '24h', '7d', '30d'] as const;
export type ReadingsRange = (typeof READINGS_RANGES)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface ReportWindow {
  /** 报表周期（day / week / month）。 */
  period: OutputReportPeriod;
  /** 窗口起点毫秒（含）。 */
  startMs: number;
  /** 窗口终点毫秒（不含）。 */
  endMs: number;
  /** 上一等长自然周期（环比用）。 */
  previousStartMs: number;
  previousEndMs: number;
  /** 周期中文名：日报（昨日）/ 周报（上周）/ 月报（上月）。 */
  label: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时间格式化（YYYY-MM-DD HH:mm，服务器本地时区）。 */
export function formatLocal(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 本地日期键（YYYY-MM-DD，供日上限与日志使用）。 */
export function localDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localMidnight(ms: number): Date {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d;
}

function lastMondayOf(day: Date): Date {
  const d = new Date(day);
  const daysSinceMonday = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - daysSinceMonday);
  return d;
}

/** 上一完整自然周期（服务器本地时间）。 */
export function reportWindowOf(period: OutputReportPeriod, now: number): ReportWindow {
  const today = localMidnight(now);
  if (period === 'day') {
    const start = new Date(today);
    start.setDate(start.getDate() - 1);
    const prevStart = new Date(start);
    prevStart.setDate(prevStart.getDate() - 1);
    return {
      period,
      startMs: start.getTime(),
      endMs: today.getTime(),
      previousStartMs: prevStart.getTime(),
      previousEndMs: start.getTime(),
      label: '日报（昨日）',
    };
  }
  if (period === 'week') {
    const thisMonday = lastMondayOf(today);
    const lastMonday = new Date(thisMonday);
    lastMonday.setDate(lastMonday.getDate() - 7);
    const prevMonday = new Date(lastMonday);
    prevMonday.setDate(prevMonday.getDate() - 7);
    return {
      period,
      startMs: lastMonday.getTime(),
      endMs: thisMonday.getTime(),
      previousStartMs: prevMonday.getTime(),
      previousEndMs: lastMonday.getTime(),
      label: '周报（上周）',
    };
  }
  const thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const prevMonth = new Date(today.getFullYear(), today.getMonth() - 2, 1);
  return {
    period,
    startMs: lastMonth.getTime(),
    endMs: thisMonth.getTime(),
    previousStartMs: prevMonth.getTime(),
    previousEndMs: lastMonth.getTime(),
    label: '月报（上月）',
  };
}

/** 报表趋势分桶：day→24×1h、week→28×6h、month→30×1d（从窗口起点对齐）。 */
export function reportTrendBuckets(
  period: OutputReportPeriod,
  window: ReportWindow,
): { starts: number[]; stepMs: number } {
  const stepMs = period === 'day' ? HOUR : period === 'week' ? 6 * HOUR : DAY;
  const count = period === 'day' ? 24 : period === 'week' ? 28 : 30;
  const starts: number[] = [];
  for (let i = 0; i < count; i += 1) starts.push(window.startMs + i * stepMs);
  return { starts, stepMs };
}

/** 工具/读数时间窗：[now - span, now]（`range` 枚举，默认 24h）。 */
export function rangeWindowOf(range: ReadingsRange, now: number): { fromMs: number; toMs: number } {
  const span = range === '1h' ? HOUR : range === '24h' ? DAY : range === '7d' ? 7 * DAY : 30 * DAY;
  return { fromMs: now - span, toMs: now };
}

export interface ReadingsBuckets {
  range: ReadingsRange;
  windowStart: number;
  windowEnd: number;
  stepMs: number;
  starts: number[];
}

function alignFloor(now: number, stepMs: number): number {
  const d = new Date(now);
  d.setSeconds(0, 0);
  d.setMilliseconds(0);
  if (stepMs === 5 * MINUTE) {
    d.setMinutes(Math.floor(d.getMinutes() / 5) * 5);
    return d.getTime();
  }
  if (stepMs === HOUR) {
    d.setMinutes(0);
    return d.getTime();
  }
  if (stepMs === 6 * HOUR) {
    d.setMinutes(0);
    d.setHours(Math.floor(d.getHours() / 6) * 6);
    return d.getTime();
  }
  d.setHours(0);
  return d.getTime();
}

/** 读数桶列表（本地时间对齐；最后一个桶为当前部分桶，窗口 [windowStart, windowEnd) 含当前）。 */
export function readingsBucketsOf(range: ReadingsRange, now: number): ReadingsBuckets {
  const stepMs =
    range === '1h' ? 5 * MINUTE : range === '24h' ? HOUR : range === '7d' ? 6 * HOUR : DAY;
  const count = range === '1h' ? 12 : range === '24h' ? 24 : range === '7d' ? 28 : 30;
  const aligned = alignFloor(now, stepMs);
  const windowEnd = aligned + stepMs;
  const windowStart = windowEnd - count * stepMs;
  const starts: number[] = [];
  for (let i = 0; i < count; i += 1) starts.push(windowStart + i * stepMs);
  return { range, windowStart, windowEnd, stepMs, starts };
}
