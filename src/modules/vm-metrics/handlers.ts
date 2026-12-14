import { HttpError } from '../../infra/errors.js';
import { moduleLogger } from '../../infra/logger.js';
import { createMetricsCache } from './cache.js';
import { vmErrorCategory } from './client.js';
import { getVmConfig } from './config.js';
import { parseMetricsQuery } from './query-range.js';
import type { MetricsQueryArgs, MetricsQueryParams } from './query-range.js';
import { queryHostMetrics, queryMonitorMetrics } from './queries.js';
import type { VmConfig, VmConfigEnabled } from './config.js';

/*
 * 两个管理员查询 handler。顺序固定：路由鉴权（router）→ 实体存在性（404）
 * → 参数校验（400）→ 缓存 → VM。VM 未启用 200 enabled:false；已启用但不可用
 * 503 vm_unavailable（固定文案，不回显上游地址/body/堆栈）。
 */
const logger = moduleLogger('vm-metrics-query');

export type MetricsCache = ReturnType<typeof createMetricsCache>;
type SendResponse = (res: unknown, status: number, payload: unknown) => void;
type FindEntity = (id: number) => unknown;
type MetricsRoute = { params?: unknown[]; query?: MetricsQueryParams | null };
type ComputeInput = {
  id: number;
  entity: unknown;
  args: MetricsQueryArgs;
  config: VmConfigEnabled;
};
type ComputeFn = (input: ComputeInput) => Promise<unknown[]>;

type HandleOptions = { kind: 'host' | 'monitor'; find: FindEntity; compute: ComputeFn };

const hostCompute: ComputeFn = ({ id, args, config }) => queryHostMetrics({ id, args, config });

const hostOptions = (find: FindEntity): HandleOptions => ({
  kind: 'host',
  find,
  compute: hostCompute,
});

const monitorOptions = (find: FindEntity): HandleOptions => ({
  kind: 'monitor',
  find,
  compute: monitorCompute,
});

const monitorCompute: ComputeFn = ({ id, entity, args, config }) =>
  // 边界：entity 为监控行/测试对象，base 直接读取 type。
  queryMonitorMetrics({ id, type: (entity as { type?: unknown }).type, args, config });

export type CreateMetricsHandlersDeps = {
  sendResponse?: SendResponse;
  findHost?: FindEntity;
  findMonitor?: FindEntity;
  cache?: MetricsCache;
};

function entityId(raw: unknown): number | null {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function unavailable(): HttpError {
  return new HttpError(503, '长期历史暂不可用', { code: 'vm_unavailable' });
}

function disabledPayload(
  args: MetricsQueryArgs,
  config: VmConfig,
): {
  enabled: boolean;
  range: string;
  step: number;
  latencyOffsetSeconds: number;
  series: unknown[];
} {
  return {
    enabled: false,
    range: args.range,
    step: args.effectiveStep,
    latencyOffsetSeconds: config.latencyOffsetSeconds,
    series: [],
  };
}

function successPayload(args: MetricsQueryArgs, config: VmConfig, series: unknown[]) {
  return {
    enabled: true,
    range: args.range,
    step: args.effectiveStep,
    latencyOffsetSeconds: config.latencyOffsetSeconds,
    series,
  };
}

/**
 * 应用层查询缓存键。监控项必须带类型与 target_version：
 * 类型/目标变更会递增 target_version，避免 10s TTL 内命中旧类型序列
 * （如 HTTP→TCP 仍返回 http_status/证书组）或变更前的目标历史。
 */
export function metricsCacheKey(
  kind: string,
  id: number,
  args: { range: string; effectiveStep: number },
  entity: unknown,
): string {
  // 边界：entity 为路由实体行/测试对象，base 直接读取 type/target_version。
  const view = entity as { type?: unknown; target_version?: unknown } | null | undefined;
  if (kind === 'monitor') {
    const type = typeof view?.type === 'string' ? view.type : 'unknown';
    const version = Number(view?.target_version);
    return `monitor:${type}:${Number.isSafeInteger(version) ? version : 0}:${id}:${args.range}:${args.effectiveStep}`;
  }
  return `host:${id}:${args.range}:${args.effectiveStep}`;
}

export function createMetricsHandlers(deps: CreateMetricsHandlersDeps = {}) {
  const { sendResponse, findHost, findMonitor, cache } = deps;
  const metricsCache = cache || createMetricsCache();
  // 边界：路由/组合根注入的响应与实体查询函数；base 直接调用，缺省时同样抛 TypeError。
  const send = sendResponse as SendResponse;
  const lookupHost = findHost as FindEntity;
  const lookupMonitor = findMonitor as FindEntity;

  async function handleWithEntity(
    req: unknown,
    res: unknown,
    route: MetricsRoute,
    options: HandleOptions,
  ): Promise<void> {
    const { params, query } = route;
    const { kind, find, compute } = options;
    // base 用 id===null ? null : find(id) 后统一 404；这里在 null/未命中时抛同一 404。
    const id = entityId(params?.[0]);
    if (id === null) throw new HttpError(404, kind === 'host' ? '主机不存在' : '监控项不存在');
    const entity = find(id);
    if (!entity) throw new HttpError(404, kind === 'host' ? '主机不存在' : '监控项不存在');
    const args = parseMetricsQuery(query);
    const config = getVmConfig();
    if (!config.enabled) {
      send(res, 200, disabledPayload(args, config));
      return;
    }
    // 边界：运行期前提——enabled 分支由 readVmConfig 填充地址/超时参数。
    const active = config as VmConfigEnabled;
    const key = metricsCacheKey(kind, id, args, entity);
    const cached = metricsCache.get(key);
    if (cached) {
      send(res, 200, cached);
      return;
    }
    try {
      const series = await compute({ id, entity, args, config: active });
      const payload = successPayload(args, active, series);
      metricsCache.set(key, payload);
      send(res, 200, payload);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      logger.warn('指标查询失败', { category: vmErrorCategory(error) });
      throw unavailable();
    }
  }

  function handleHostMetrics(req: unknown, res: unknown, route: MetricsRoute = {}) {
    return handleWithEntity(req, res, route, hostOptions(lookupHost));
  }

  function handleMonitorMetrics(req: unknown, res: unknown, route: MetricsRoute = {}) {
    return handleWithEntity(req, res, route, monitorOptions(lookupMonitor));
  }

  return { handleHostMetrics, handleMonitorMetrics, metricsCache };
}
