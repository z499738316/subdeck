import { vmQueryRange } from './client.js';
import {
  hostPromql,
  normalizeHostSeries,
  normalizeServiceSeries,
  sanitizeHostSeries,
  servicePromql,
} from './query-range.js';

/*
 * 查询编排：固定 PromQL + 服务端时间窗口（end=当前时间，start=end-range）。
 * 所有失败向上抛 VmUnavailableError，由 handler 统一映射 503。
 */
async function runRange(config, { query, start, end, step, fetchImpl }) {
  return vmQueryRange(config, { query, start, end, step, fetchImpl });
}

export function metricsWindow(rangeSeconds, nowMs) {
  const end = Math.floor(nowMs / 1000);
  return { end, start: end - rangeSeconds };
}

export async function queryHostMetrics({ id, args, config, fetchImpl, nowMs = Date.now() }) {
  const { start, end } = metricsWindow(args.rangeSeconds, nowMs);
  const raw = await runRange(config, {
    query: hostPromql(id, args.effectiveStep),
    start,
    end,
    step: args.effectiveStep,
    fetchImpl,
  });
  return sanitizeHostSeries(normalizeHostSeries(raw, args.effectiveStep));
}

export async function queryMonitorMetrics({
  id,
  type,
  args,
  config,
  fetchImpl,
  nowMs = Date.now(),
}) {
  const { start, end } = metricsWindow(args.rangeSeconds, nowMs);
  const kinds = ['availability', 'latency'];
  if (type === 'http') kinds.push('httpStatus', 'cert');
  const results = {};
  const settled = await Promise.all(
    kinds.map((kind) =>
      runRange(config, {
        query: servicePromql(id, args.effectiveStep, kind),
        start,
        end,
        step: args.effectiveStep,
        fetchImpl,
      }),
    ),
  );
  kinds.forEach((kind, index) => {
    results[kind] = settled[index];
  });
  return normalizeServiceSeries(results, type);
}
