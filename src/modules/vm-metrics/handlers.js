import { HttpError } from '../../infra/errors.js';
import { moduleLogger } from '../../infra/logger.js';
import { createMetricsCache } from './cache.js';
import { vmErrorCategory } from './client.js';
import { getVmConfig } from './config.js';
import { parseMetricsQuery } from './query-range.js';
import { queryHostMetrics, queryMonitorMetrics } from './queries.js';

/*
 * 两个管理员查询 handler。顺序固定：路由鉴权（router）→ 实体存在性（404）
 * → 参数校验（400）→ 缓存 → VM。VM 未启用 200 enabled:false；已启用但不可用
 * 503 vm_unavailable（固定文案，不回显上游地址/body/堆栈）。
 */
const logger = moduleLogger('vm-metrics-query');

function entityId(raw) {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function unavailable() {
  return new HttpError(503, '长期历史暂不可用', { code: 'vm_unavailable' });
}

function disabledPayload(args, config) {
  return {
    enabled: false,
    range: args.range,
    step: args.effectiveStep,
    latencyOffsetSeconds: config.latencyOffsetSeconds,
    series: [],
  };
}

function successPayload(args, config, series) {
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
export function metricsCacheKey(kind, id, args, entity) {
  if (kind === 'monitor') {
    const type = typeof entity?.type === 'string' ? entity.type : 'unknown';
    const version = Number(entity?.target_version);
    return `monitor:${type}:${Number.isSafeInteger(version) ? version : 0}:${id}:${args.range}:${args.effectiveStep}`;
  }
  return `host:${id}:${args.range}:${args.effectiveStep}`;
}

export function createMetricsHandlers({ sendResponse, findHost, findMonitor, cache } = {}) {
  const metricsCache = cache || createMetricsCache();

  async function handleWithEntity(req, res, { params, query }, { kind, find, compute }) {
    const id = entityId(params?.[0]);
    const entity = id === null ? null : find(id);
    if (!entity) throw new HttpError(404, kind === 'host' ? '主机不存在' : '监控项不存在');
    const args = parseMetricsQuery(query);
    const config = getVmConfig();
    if (!config.enabled) {
      sendResponse(res, 200, disabledPayload(args, config));
      return;
    }
    const key = metricsCacheKey(kind, id, args, entity);
    const cached = metricsCache.get(key);
    if (cached) {
      sendResponse(res, 200, cached);
      return;
    }
    try {
      const series = await compute({ id, entity, args, config });
      const payload = successPayload(args, config, series);
      metricsCache.set(key, payload);
      sendResponse(res, 200, payload);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      logger.warn('指标查询失败', { category: vmErrorCategory(error) });
      throw unavailable();
    }
  }

  function handleHostMetrics(req, res, route = {}) {
    return handleWithEntity(req, res, route, {
      kind: 'host',
      find: findHost,
      compute: ({ id, args, config }) => queryHostMetrics({ id, args, config }),
    });
  }

  function handleMonitorMetrics(req, res, route = {}) {
    return handleWithEntity(req, res, route, {
      kind: 'monitor',
      find: findMonitor,
      compute: ({ id, entity, args, config }) =>
        queryMonitorMetrics({ id, type: entity.type, args, config }),
    });
  }

  return { handleHostMetrics, handleMonitorMetrics, metricsCache };
}
