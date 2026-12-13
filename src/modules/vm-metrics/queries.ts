import { vmQueryRange } from './client.js';
import {
  hostPromql,
  normalizeHostSeries,
  normalizeServiceSeries,
  sanitizeHostSeries,
  servicePromql,
} from './query-range.js';
import type { HostSeries } from './query-range.js';
import type { VmClientConfig } from './client.js';

/*
 * 查询编排：固定 PromQL + 服务端时间窗口（end=当前时间，start=end-range）。
 * 所有失败向上抛 VmUnavailableError，由 handler 统一映射 503。
 */

/** 查询参数子集：b4 QueryArgs 与 handlers 解析结果都满足。 */
export type QueryArgsLike = { rangeSeconds: number; effectiveStep: number };

export type HostMetricsInput = {
  id: number;
  args: QueryArgsLike;
  config: VmClientConfig;
  fetchImpl?: unknown;
  nowMs?: number;
};

export type MonitorMetricsInput = HostMetricsInput & { type?: unknown };

async function runRange(
  config: VmClientConfig,
  {
    query,
    start,
    end,
    step,
    fetchImpl,
  }: { query: string; start: number; end: number; step: number; fetchImpl?: unknown },
) {
  return vmQueryRange(config, { query, start, end, step, fetchImpl });
}

export function metricsWindow(rangeSeconds: number, nowMs: number) {
  const end = Math.floor(nowMs / 1000);
  return { end, start: end - rangeSeconds };
}

export async function queryHostMetrics({
  id,
  args,
  config,
  fetchImpl,
  nowMs = Date.now(),
}: HostMetricsInput): Promise<HostSeries[]> {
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
}: MonitorMetricsInput): Promise<HostSeries[]> {
  const { start, end } = metricsWindow(args.rangeSeconds, nowMs);
  const kinds = ['availability', 'latency'];
  if (type === 'http') kinds.push('httpStatus', 'cert');
  const results: Record<string, unknown> = {};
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
