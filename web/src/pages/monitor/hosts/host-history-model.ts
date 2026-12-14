import type { MetricsPoint, MetricsRange, MetricsSeries } from '../monitor-types';
import {
  formatPointTime,
  historyFixed,
  metricsRangeLabel,
  seriesPoints,
  type HistoryChartGroup,
} from '../history/history-model';

export type { HistoryChartGroup, HistorySeriesSpec } from '../history/history-model';

/**
 * 主机历史图模型：7 组固定图表、按时间 join used/total、网络派生序列换算单位、
 * 摘要与 x 轴标签。只消费 API 返回的数值；非有限值/非整数时间戳直接跳过，
 * 缺点保持 null（断线），绝不补 0。
 */
export type HostGroupKey = 'cpu' | 'load' | 'memory' | 'disk' | 'network' | 'latency' | 'loss';

const HOST_GROUP_TITLES: Record<HostGroupKey, string> = {
  cpu: 'CPU 使用率（%）',
  load: '系统负载',
  memory: '内存使用率（%）',
  disk: '磁盘使用率（%）',
  network: '网络速率',
  latency: '延迟（ms）',
  loss: '丢包率（%）',
};

function valuesOf(points: MetricsPoint[]): number[] {
  return points.map(([, value]) => value);
}

function last(points: MetricsPoint[]): number | null {
  return points.length ? points[points.length - 1][1] : null;
}

function round(value: number | null, digits = 0): string {
  if (value === null) return '—';
  const factor = 10 ** digits;
  return String(Math.round(value * factor) / factor);
}

function minMax(values: number[]): { min: number | null; max: number | null } {
  if (!values.length) return { min: null, max: null };
  return { min: Math.min(...values), max: Math.max(...values) };
}

function toRows(
  entries: Array<{ key: string; points: MetricsPoint[] }>,
  range: MetricsRange,
): Record<string, string | number | null>[] {
  const times = new Set<number>();
  for (const entry of entries) for (const [ts] of entry.points) times.add(ts);
  return [...times]
    .sort((a, b) => a - b)
    .map((ts) => {
      const row: Record<string, string | number | null> = {
        label: formatPointTime(ts, range),
        at: ts,
      };
      for (const entry of entries) {
        const point = entry.points.find(([at]) => at === ts);
        row[entry.key] = point ? point[1] : null;
      }
      return row;
    });
}

function singleGroup(
  key: HostGroupKey,
  entries: Array<{
    key: string;
    label: string;
    tone: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
    points: MetricsPoint[];
  }>,
  summary: string,
  range: MetricsRange,
  options: { yDomain?: [0, 100]; unitSuffix?: string } = {},
): HistoryChartGroup {
  const hasData = entries.some((entry) => entry.points.length > 0);
  const title = HOST_GROUP_TITLES[key] + (options.unitSuffix ?? '');
  return {
    key,
    title,
    rows: hasData ? toRows(entries, range) : [],
    series: entries.map(({ key: seriesKey, label, tone }) => ({ key: seriesKey, label, tone })),
    summary: hasData ? summary : '',
    hasData,
    ...(options.yDomain ? { yDomain: options.yDomain } : {}),
    chartAriaLabel: `${title}折线图，${metricsRangeLabel(range)}${hasData ? `，${summary}` : '，暂无数据'}`,
  };
}

function percentGroup(
  key: 'memory' | 'disk',
  usedMetric: string,
  totalMetric: string,
  series: MetricsSeries[],
  range: MetricsRange,
): HistoryChartGroup {
  const used = new Map(seriesPoints(series, usedMetric));
  const total = new Map(seriesPoints(series, totalMetric));
  const points: MetricsPoint[] = [];
  for (const [ts, usedValue] of used) {
    const totalValue = total.get(ts);
    if (!Number.isFinite(totalValue) || totalValue === undefined || totalValue <= 0) continue;
    const percent = (usedValue / totalValue) * 100;
    if (Number.isFinite(percent)) points.push([ts, percent]);
  }
  const values = valuesOf(points);
  const { min, max } = minMax(values);
  const summary = points.length
    ? `最近 ${historyFixed(last(points))}% · 最低 ${historyFixed(min)}% · 最高 ${historyFixed(max)}%`
    : '';
  return singleGroup(
    key,
    [{ key: 'value', label: HOST_GROUP_TITLES[key], tone: 1, points }],
    summary,
    range,
    { yDomain: [0, 100] },
  );
}

function networkGroup(series: MetricsSeries[], range: MetricsRange): HistoryChartGroup {
  const receive = seriesPoints(series, 'subdeck_host_network_receive_bytes_per_second');
  const transmit = seriesPoints(series, 'subdeck_host_network_transmit_bytes_per_second');
  const peakBytes = Math.max(0, ...valuesOf(receive), ...valuesOf(transmit));
  const unit = peakBytes >= 1024 * 1024 ? 'MB/s' : peakBytes >= 1024 ? 'KB/s' : 'B/s';
  const divisor = unit === 'MB/s' ? 1024 * 1024 : unit === 'KB/s' ? 1024 : 1;
  const scale = (points: MetricsPoint[]): MetricsPoint[] =>
    points.map(([ts, value]) => [ts, value / divisor]);
  const receiveScaled = scale(receive);
  const transmitScaled = scale(transmit);
  const lastReceive = last(receiveScaled);
  const lastTransmit = last(transmitScaled);
  const peak = peakBytes / divisor;
  const summary =
    receiveScaled.length || transmitScaled.length
      ? `最近 下行 ${historyFixed(lastReceive)} ${unit} · 上行 ${historyFixed(lastTransmit)} ${unit} · 峰值 ${historyFixed(peak)} ${unit}`
      : '';
  return singleGroup(
    'network',
    [
      { key: 'down', label: '下行', tone: 1, points: receiveScaled },
      { key: 'up', label: '上行', tone: 2, points: transmitScaled },
    ],
    summary,
    range,
    { unitSuffix: `（${unit}）` },
  );
}

function cpuGroup(series: MetricsSeries[] | undefined, range: MetricsRange): HistoryChartGroup {
  const points = seriesPoints(series, 'subdeck_host_cpu_percent');
  const { min, max } = minMax(valuesOf(points));
  return singleGroup(
    'cpu',
    [{ key: 'value', label: HOST_GROUP_TITLES.cpu, tone: 1, points }],
    points.length
      ? `最近 ${historyFixed(last(points))}% · 最低 ${historyFixed(min)}% · 最高 ${historyFixed(max)}%`
      : '',
    range,
    { yDomain: [0, 100] },
  );
}

function loadGroup(series: MetricsSeries[] | undefined, range: MetricsRange): HistoryChartGroup {
  const load1 = seriesPoints(series, 'subdeck_host_load1');
  const load5 = seriesPoints(series, 'subdeck_host_load5');
  const load15 = seriesPoints(series, 'subdeck_host_load15');
  const summary =
    load1.length || load5.length || load15.length
      ? `最近 ${historyFixed(last(load1), 2)} / ${historyFixed(last(load5), 2)} / ${historyFixed(last(load15), 2)} · 最高 ${historyFixed(minMax(valuesOf(load1)).max, 2)}（1 分钟）`
      : '';
  return singleGroup(
    'load',
    [
      { key: 'load1', label: '1 分钟', tone: 1, points: load1 },
      { key: 'load5', label: '5 分钟', tone: 2, points: load5 },
      { key: 'load15', label: '15 分钟', tone: 3, points: load15 },
    ],
    summary,
    range,
  );
}

function latencyGroup(series: MetricsSeries[] | undefined, range: MetricsRange): HistoryChartGroup {
  const points = seriesPoints(series, 'subdeck_host_latency_ms');
  const values = valuesOf(points);
  return singleGroup(
    'latency',
    [{ key: 'value', label: HOST_GROUP_TITLES.latency, tone: 1, points }],
    points.length
      ? `最近 ${round(last(points))} ms · 平均 ${round(values.reduce((a, b) => a + b, 0) / values.length)} ms · 最高 ${round(Math.max(...values))} ms`
      : '',
    range,
  );
}

function lossGroup(series: MetricsSeries[] | undefined, range: MetricsRange): HistoryChartGroup {
  const points = seriesPoints(series, 'subdeck_host_packet_loss_percent');
  return singleGroup(
    'loss',
    [{ key: 'value', label: HOST_GROUP_TITLES.loss, tone: 1, points }],
    points.length
      ? `最近 ${historyFixed(last(points))}% · 最高 ${historyFixed(minMax(valuesOf(points)).max)}%`
      : '',
    range,
    { yDomain: [0, 100] },
  );
}

export function buildHostHistory(
  series: MetricsSeries[] | undefined,
  range: MetricsRange,
): { groups: HistoryChartGroup[]; hasAnyData: boolean } {
  const groups: HistoryChartGroup[] = [
    cpuGroup(series, range),
    loadGroup(series, range),
    percentGroup(
      'memory',
      'subdeck_host_memory_used_bytes',
      'subdeck_host_memory_total_bytes',
      series || [],
      range,
    ),
    percentGroup(
      'disk',
      'subdeck_host_disk_used_bytes',
      'subdeck_host_disk_total_bytes',
      series || [],
      range,
    ),
    networkGroup(series || [], range),
    latencyGroup(series, range),
    lossGroup(series, range),
  ];
  return { groups, hasAnyData: groups.some((group) => group.hasData) };
}
