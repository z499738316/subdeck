import type { MetricsPoint, MetricsRange, MetricsSeries } from '@/lib/api-types';

/** 历史图共用：范围文案、本地时间标签、按指标取值、有限点校验。 */
export interface HistorySeriesSpec {
  key: string;
  label: string;
  tone: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
}

export interface HistoryChartGroup {
  key: string;
  title: string;
  rows: Record<string, string | number | null>[];
  series: HistorySeriesSpec[];
  summary: string;
  hasData: boolean;
  yDomain?: [0, 100];
  chartAriaLabel: string;
}

const RANGE_LABELS: Record<MetricsRange, string> = {
  '1h': '1 小时',
  '24h': '24 小时',
  '7d': '7 天',
  '30d': '30 天',
};

export function metricsRangeLabel(range: MetricsRange): string {
  return RANGE_LABELS[range];
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** x 轴按范围与本地时区格式化；1h/24h 只显示 HH:mm，7d/30d 加日期。 */
export function formatPointTime(ts: number, range: MetricsRange): string {
  const date = new Date(ts * 1000);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (range === '1h' || range === '24h') return time;
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`;
}

export function isFinitePoint(point: MetricsPoint): point is MetricsPoint {
  return (
    Array.isArray(point) &&
    Number.isSafeInteger(point[0]) &&
    point[0] > 0 &&
    typeof point[1] === 'number' &&
    Number.isFinite(point[1])
  );
}

/** 指标名 → 按时间升序、去重的有限点；同一时间以后出现的点为准。 */
export function seriesPoints(series: MetricsSeries[] | undefined, metric: string): MetricsPoint[] {
  const points = new Map<number, number>();
  for (const item of series || []) {
    if (item?.metric !== metric) continue;
    for (const point of item.points || []) {
      if (isFinitePoint(point)) points.set(point[0], point[1]);
    }
  }
  return [...points.entries()].sort((a, b) => a[0] - b[0]);
}

export function historyFixed(value: number | null, digits = 1): string {
  return value === null ? '—' : value.toFixed(digits);
}
