import type { MetricsPoint, MetricsRange, MetricsSeries, MonitorType } from '../monitor-types';
import {
  formatPointTime,
  metricsRangeLabel,
  seriesPoints,
  type HistoryChartGroup,
  type HistorySeriesSpec,
} from '../history/history-model';

/**
 * 服务历史图模型：可用率/响应时间/HTTP 状态码/证书剩余天数。
 * 可用率 0% 是有效值；无样本缺点保持 null（断线）；HTTP 组仅 HTTP 类型；
 * 证书组仅 HTTP 类型且至少 1 个有效点，剩余天数按每个样本时间计算。
 */
export type ServiceGroupKey = 'availability' | 'latency' | 'http' | 'cert';

export interface ServiceHistoryGroup extends Omit<HistoryChartGroup, 'key'> {
  key: ServiceGroupKey;
  curve?: 'monotone' | 'stepAfter';
  summaryTone?: 'warn' | 'danger';
}

const TITLES: Record<ServiceGroupKey, string> = {
  availability: '可用率（%）',
  latency: '响应时间（ms）',
  http: 'HTTP 状态码',
  cert: '证书剩余天数',
};

function toRows(points: MetricsPoint[], range: MetricsRange, key: string) {
  return points.map(([ts, value]) => ({
    label: formatPointTime(ts, range),
    at: ts,
    [key]: value,
  }));
}

function group(
  key: ServiceGroupKey,
  points: MetricsPoint[],
  range: MetricsRange,
  summary: string,
  options: {
    series?: HistorySeriesSpec[];
    curve?: 'monotone' | 'stepAfter';
    yDomain?: [0, 100];
    summaryTone?: 'warn' | 'danger';
  } = {},
): ServiceHistoryGroup {
  const hasData = points.length > 0;
  const title = TITLES[key];
  return {
    key,
    title,
    rows: hasData ? toRows(points, range, 'value') : [],
    series: options.series ?? [{ key: 'value', label: title, tone: 1 }],
    summary: hasData ? summary : '',
    hasData,
    ...(options.curve ? { curve: options.curve } : {}),
    ...(options.yDomain ? { yDomain: options.yDomain } : {}),
    ...(options.summaryTone ? { summaryTone: options.summaryTone } : {}),
    chartAriaLabel: `${title}折线图，${metricsRangeLabel(range)}${hasData ? `，${summary}` : '，暂无数据'}`,
  };
}

function fixed(value: number, digits = 1): string {
  return value.toFixed(digits);
}

function availabilityGroup(points: MetricsPoint[], range: MetricsRange) {
  const values = points.map(([, value]) => Math.min(100, Math.max(0, value)));
  const clean = points.map(([ts], index): MetricsPoint => [ts, values[index]]);
  const summary = clean.length
    ? `最近 ${fixed(values[values.length - 1])}% · 最低 ${fixed(Math.min(...values))}%`
    : '';
  return group('availability', clean, range, summary, { yDomain: [0, 100] });
}

function latencyGroup(points: MetricsPoint[], range: MetricsRange) {
  const values = points.map(([, value]) => Math.max(0, value));
  const clean = points.map(([ts], index): MetricsPoint => [ts, values[index]]);
  const summary = clean.length
    ? `最近 ${Math.round(values[values.length - 1])} ms · 平均 ${Math.round(values.reduce((a, b) => a + b, 0) / values.length)} ms · 最高 ${Math.round(Math.max(...values))} ms`
    : '';
  return group('latency', clean, range, summary);
}

function httpGroup(points: MetricsPoint[], range: MetricsRange) {
  const values = points.map(([, value]) => Math.round(value));
  const clean = points.map(([ts], index): MetricsPoint => [ts, values[index]]);
  const abnormal = values.filter((code) => code < 200 || code >= 300).length;
  const summary = clean.length
    ? `最近 ${values[values.length - 1]} · ${abnormal > 0 ? `非 2xx ${abnormal} 个时段` : '无非 2xx'}`
    : '';
  return group('http', clean, range, summary, { curve: 'stepAfter' });
}

function certGroup(points: MetricsPoint[], range: MetricsRange) {
  const days: MetricsPoint[] = [];
  for (const [ts, expiresSeconds] of points) {
    if (!Number.isFinite(expiresSeconds) || expiresSeconds <= 0) continue;
    const remaining = Math.floor((expiresSeconds - ts) / 86400);
    if (Number.isFinite(remaining)) days.push([ts, remaining]);
  }
  if (!days.length) return null;
  const latest = days[days.length - 1][1];
  const lowest = Math.min(...days.map(([, value]) => value));
  let summary: string;
  let summaryTone: 'warn' | 'danger' | undefined;
  if (latest <= 0) {
    summary = '过期';
    summaryTone = 'danger';
  } else {
    summary = `剩余 ${latest} 天 · 最低 ${lowest} 天`;
    if (latest <= 30 || lowest <= 30) {
      summary += '（30 天内到期）';
      summaryTone = 'warn';
    }
  }
  return group('cert', days, range, summary, { summaryTone });
}

export function buildServiceHistory(
  series: MetricsSeries[] | undefined,
  monitorType: MonitorType,
  range: MetricsRange,
): { groups: ServiceHistoryGroup[]; hasAnyData: boolean } {
  const availability = seriesPoints(series, 'subdeck_service_availability_percent');
  const latency = seriesPoints(series, 'subdeck_service_latency_ms');
  const groups: ServiceHistoryGroup[] = [
    availabilityGroup(availability, range),
    latencyGroup(latency, range),
  ];
  if (monitorType === 'http') {
    groups.push(httpGroup(seriesPoints(series, 'subdeck_service_http_status'), range));
    const cert = certGroup(
      seriesPoints(series, 'subdeck_service_cert_expires_timestamp_seconds'),
      range,
    );
    if (cert) groups.push(cert);
  }
  return { groups, hasAnyData: groups.some((item) => item.hasData) };
}
