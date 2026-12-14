import type { MonitorChartPoint } from '../monitor-types';

/** 响应时间曲线：24 小时、5 分钟桶、只统计成功心跳的桶内平均（02-ui §6.9）。 */

export const RESPONSE_BUCKET_MS = 5 * 60 * 1000;
export const RESPONSE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RESPONSE_BUCKET_COUNT = RESPONSE_WINDOW_MS / RESPONSE_BUCKET_MS;

export interface ResponseBucket {
  /** 桶起点时间戳（毫秒）。 */
  at: number;
  label: string;
  /** 桶内成功心跳平均响应；缺失桶为 null。 */
  ms: number | null;
}

export type ResponseCurveState = 'empty' | 'accumulating' | 'ready';

export interface ResponseSummary {
  state: ResponseCurveState;
  valid: number;
  current: number | null;
  min: number | null;
  max: number | null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function bucketLabel(at: number): string {
  const date = new Date(at);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 把成功心跳点聚合到以 now 结尾的 24h × 5min 桶；缺失桶保留 null，不插值。 */
export function bucketResponsePoints(
  points: MonitorChartPoint[],
  now = Date.now(),
): ResponseBucket[] {
  const start = now - RESPONSE_WINDOW_MS;
  const sums = new Array<number>(RESPONSE_BUCKET_COUNT).fill(0);
  const counts = new Array<number>(RESPONSE_BUCKET_COUNT).fill(0);

  for (const point of points) {
    if (!Number.isFinite(point.at) || !Number.isFinite(point.ms) || point.ms < 0) continue;
    if (point.at < start || point.at > now) continue;
    const index = Math.min(
      RESPONSE_BUCKET_COUNT - 1,
      Math.floor((point.at - start) / RESPONSE_BUCKET_MS),
    );
    sums[index] += point.ms;
    counts[index] += 1;
  }

  return Array.from({ length: RESPONSE_BUCKET_COUNT }, (_, index) => {
    const at = start + index * RESPONSE_BUCKET_MS;
    return {
      at,
      label: bucketLabel(at),
      ms: counts[index] > 0 ? sums[index] / counts[index] : null,
    };
  });
}

export function summarizeResponseBuckets(buckets: ResponseBucket[]): ResponseSummary {
  const values = buckets.filter((bucket) => bucket.ms !== null) as (ResponseBucket & {
    ms: number;
  })[];
  if (values.length === 0) {
    return { state: 'empty', valid: 0, current: null, min: null, max: null };
  }
  const current = values[values.length - 1].ms;
  let min = values[0].ms;
  let max = values[0].ms;
  for (const bucket of values) {
    if (bucket.ms < min) min = bucket.ms;
    if (bucket.ms > max) max = bucket.ms;
  }
  return {
    state: values.length < 2 ? 'accumulating' : 'ready',
    valid: values.length,
    current,
    min,
    max,
  };
}

function labelMs(value: number): string {
  return `${Math.round(value)} 毫秒`;
}

export function responseChartAriaLabel(summary: ResponseSummary): string {
  if (summary.state === 'empty') return '最近 24 小时响应时间曲线：暂无最近数据';
  if (summary.state === 'accumulating') {
    return `最近 24 小时响应时间曲线：正在积累数据，共 ${summary.valid} 个有效点`;
  }
  return `最近 24 小时响应时间曲线：当前 ${labelMs(summary.current ?? 0)}，最低 ${labelMs(
    summary.min ?? 0,
  )}，最高 ${labelMs(summary.max ?? 0)}，${summary.valid} 个有效点`;
}

/** 可见摘要：当前/最低/最高/有效点；数值用毫秒 + 千分位。 */
export function responseSummaryText(summary: ResponseSummary): string {
  if (summary.state === 'empty') return '暂无最近数据';
  if (summary.state === 'accumulating') return '正在积累数据';
  return `当前 ${formatMs(summary.current)} · 最低 ${formatMs(summary.min)} · 最高 ${formatMs(
    summary.max,
  )} · ${summary.valid} 个有效点`;
}

function formatMs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${Math.round(value).toLocaleString('zh-CN')} ms`;
}

/** recharts 行：缺失桶 response 为 null（断线，不补零）。 */
export function responseChartRows(buckets: ResponseBucket[]): Record<string, unknown>[] {
  return buckets.map((bucket) => ({
    时间: bucket.label,
    '响应 ms': bucket.ms === null ? null : Math.round(bucket.ms),
  }));
}

/** 数据表行：只列出有成功心跳的桶。 */
export function responseTableRows(buckets: ResponseBucket[]): Record<string, unknown>[] {
  return buckets
    .filter((bucket) => bucket.ms !== null)
    .map((bucket) => ({
      时间: bucket.label,
      '响应 ms': Math.round(bucket.ms as number),
    }));
}
