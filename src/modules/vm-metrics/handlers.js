import { HttpError } from '../../errors.js';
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

function disabledPayload(args) {
  return { enabled: false, range: args.range, step: args.effectiveStep, series: [] };
}

function successPayload(args, series) {
  return { enabled: true, range: args.range, step: args.effectiveStep, series };
}

export function createMetricsHandlers({ sendJson, findHost, findMonitor, cache } = {}) {
  const metricsCache = cache || createMetricsCache();

  async function handleWithEntity(req, res, { params, query }, { kind, find, compute }) {
    const id = entityId(params?.[0]);
    const entity = id === null ? null : find(id);
    if (!entity) throw new HttpError(404, kind === 'host' ? '主机不存在' : '监控项不存在');
    const args = parseMetricsQuery(query);
    const config = getVmConfig();
    if (!config.enabled) {
      sendJson(res, 200, disabledPayload(args));
      return;
    }
    const key = `${kind}:${id}:${args.range}:${args.effectiveStep}`;
    const cached = metricsCache.get(key);
    if (cached) {
      sendJson(res, 200, cached);
      return;
    }
    try {
      const series = await compute({ id, entity, args, config });
      const payload = successPayload(args, series);
      metricsCache.set(key, payload);
      sendJson(res, 200, payload);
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
