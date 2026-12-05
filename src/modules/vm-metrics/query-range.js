import { HttpError } from '../../infra/errors.js';
import {
  HOST_METRICS,
  HOST_METRIC_NAMES,
  HOST_QUERY_NAMES,
  SERVICE_METRICS,
} from './prometheus.js';

/*
 * 查询参数校验、固定 PromQL 与序列派生。
 *
 * 只接受 range/step；指标名只来自白名单；实体 ID 是路由捕获的正整数。
 * step 会被提升到 range/1000 以保证每条序列 ≤1001 点，响应回显实际值。
 * 主机网络返回 B/s 派生序列；服务可用率/延迟/HTTP 状态/证书按桶聚合。
 */
export const RANGES = Object.freeze({
  '1h': { seconds: 3600, defaultStep: 60 },
  '24h': { seconds: 86400, defaultStep: 300 },
  '7d': { seconds: 604800, defaultStep: 1800 },
  '30d': { seconds: 2592000, defaultStep: 7200 },
});
export const MIN_STEP = 30;
export const MAX_STEP = 86400;
export const MAX_POINTS = 1000;
export const MAX_SERIES_POINTS = MAX_POINTS + 1;

function invalid(field) {
  return new HttpError(400, `${field} 参数不合法`, { code: `invalid_${field}` });
}

export function parseMetricsQuery(searchParams) {
  const rawRange = searchParams?.get?.('range');
  const range = rawRange === null || rawRange === undefined ? '1h' : String(rawRange);
  if (!Object.hasOwn(RANGES, range)) throw invalid('range');
  const { seconds, defaultStep } = RANGES[range];
  const rawStep = searchParams?.get?.('step');
  let step = defaultStep;
  if (rawStep !== null && rawStep !== undefined && String(rawStep) !== '') {
    if (!/^\d+$/.test(String(rawStep))) throw invalid('step');
    step = Number(rawStep);
    if (!Number.isSafeInteger(step) || step < MIN_STEP || step > MAX_STEP) throw invalid('step');
  }
  const effectiveStep = Math.max(step, Math.ceil(seconds / MAX_POINTS));
  return { range, step, effectiveStep, rangeSeconds: seconds };
}

export function hostPromql(id, step) {
  return `last_over_time({__name__=~"${HOST_METRIC_NAMES.join('|')}",host_id="${Number(id)}"}[${step}s])`;
}

export function servicePromql(id, step, kind) {
  const selector = `{monitor_id="${Number(id)}"}`;
  switch (kind) {
    case 'availability':
      return `avg_over_time(${SERVICE_METRICS.up}${selector}[${step}s]) * 100`;
    case 'latency':
      return `avg_over_time(${SERVICE_METRICS.latency}${selector}[${step}s])`;
    case 'httpStatus':
      return `max_over_time(${SERVICE_METRICS.httpStatus}${selector}[${step}s])`;
    case 'cert':
      return `last_over_time(${SERVICE_METRICS.certExpires}${selector}[${step}s])`;
    default:
      throw new Error('未知的服务指标类型');
  }
}

/** 同一指标多个标签变体按时间合并；同一时间以后出现的点为准。 */
export function mergeMetricSeries(rawSeries) {
  const byMetric = new Map();
  for (const series of rawSeries || []) {
    const name = series?.metric?.__name__;
    if (typeof name !== 'string') continue;
    let points = byMetric.get(name);
    if (!points) {
      points = new Map();
      byMetric.set(name, points);
    }
    for (const [ts, value] of series.points || []) {
      if (Number.isSafeInteger(ts) && Number.isFinite(value)) points.set(ts, value);
    }
  }
  return byMetric;
}

function sortedPoints(pointsMap) {
  const points = [...pointsMap.entries()].sort((a, b) => a[0] - b[0]);
  return points.slice(-MAX_SERIES_POINTS);
}

export function deriveNetworkRates(points, stepSeconds) {
  const out = [];
  let previous = null;
  for (const [ts, value] of points) {
    if (previous) {
      const dt = ts - previous[0];
      // 间隔明显超过一个 step 说明中间有缺口；不跨缺口计算，避免制造尖峰。
      if (dt > 0 && dt <= stepSeconds * 1.5 && value >= previous[1]) {
        out.push([ts, (value - previous[1]) / dt]);
      }
    }
    previous = [ts, value];
  }
  return out;
}

const HOST_RATE_NAMES = Object.freeze({
  [HOST_METRICS.networkReceiveTotal]: 'subdeck_host_network_receive_bytes_per_second',
  [HOST_METRICS.networkTransmitTotal]: 'subdeck_host_network_transmit_bytes_per_second',
});

/** 主机原始序列 → 响应序列（固定顺序；网络累计值转 B/s；空序列丢弃）。 */
export function normalizeHostSeries(rawSeries, stepSeconds) {
  const byMetric = mergeMetricSeries(rawSeries);
  const series = [];
  for (const name of HOST_QUERY_NAMES) {
    if (name.endsWith('_bytes_per_second')) {
      const source = Object.keys(HOST_RATE_NAMES).find((key) => HOST_RATE_NAMES[key] === name);
      const raw = byMetric.get(source);
      if (!raw) continue;
      const points = deriveNetworkRates(sortedPoints(raw), stepSeconds);
      if (points.length > 0) series.push({ metric: name, points });
      continue;
    }
    const raw = byMetric.get(name);
    if (!raw) continue;
    const points = sortedPoints(raw);
    if (points.length > 0) series.push({ metric: name, points });
  }
  return series;
}

/** 服务聚合序列按时间合并：聚合函数保留 name/group 标签，需要再按时间去重。 */
function mergeAggregated(rawSeries, min, max) {
  const merged = new Map();
  for (const series of rawSeries || []) {
    for (const [ts, value] of series.points || []) {
      if (Number.isSafeInteger(ts) && Number.isFinite(value) && value >= min && value <= max) {
        merged.set(ts, value);
      }
    }
  }
  return [...merged.entries()].sort((a, b) => a[0] - b[0]).slice(-MAX_SERIES_POINTS);
}

export function normalizeServiceSeries(results, monitorType) {
  const series = [];
  const availability = mergeAggregated(results.availability, 0, 100);
  if (availability.length > 0) {
    series.push({ metric: 'subdeck_service_availability_percent', points: availability });
  }
  const latency = mergeAggregated(results.latency, 0, Number.MAX_SAFE_INTEGER);
  if (latency.length > 0) {
    series.push({ metric: SERVICE_METRICS.latency, points: latency });
  }
  if (monitorType === 'http') {
    const status = mergeAggregated(results.httpStatus, 1, 599).map(([ts, value]) => [
      ts,
      Math.round(value),
    ]);
    if (status.length > 0) {
      series.push({ metric: SERVICE_METRICS.httpStatus, points: status });
    }
    const cert = mergeAggregated(results.cert, 1, Number.MAX_SAFE_INTEGER);
    if (cert.length > 0) {
      series.push({ metric: SERVICE_METRICS.certExpires, points: cert });
    }
  }
  return series;
}

/** 只把白名单内的指标名与有限点写入响应；防止被污染的 VM 注入未知序列。 */
export function sanitizeHostSeries(series) {
  return (series || []).filter(
    (item) =>
      HOST_QUERY_NAMES.includes(item.metric) && Array.isArray(item.points) && item.points.length,
  );
}
