import { HttpError } from '../../../infra/errors.js';
import { createMetricsCache } from '../../vm-metrics/cache.js';
import { parseMetricsQuery } from '../../vm-metrics/query-range.js';
import { queryHostMetrics, queryMonitorMetrics } from '../../vm-metrics/queries.js';
import { createMonitorStore } from '../monitors/store.js';
import { createHostStore } from '../hosts/store.js';

/*
 * 3.0-B4 长期指标查询（hosts/monitors metrics）。
 *
 * - 先实体存在性（404）再解析参数（422）；
 * - 只接受 range/step 白名单，PromQL 全为固定模板 + 数字 id；
 * - VM 未启用 200 enabled:false 且不调用 VM；不可达 503 unavailable 固定文案；
 * - 缓存每服务实例、key 含 monitor type/target_version；响应 no-store（路由层）。
 */

function invalid(field) {
  return new HttpError(422, `${field} 参数不合法`, {
    code: 'validation_failed',
    fieldErrors: [{ path: `query.${field}`, message: '参数不合法' }],
  });
}

function searchParamsOf(query) {
  if (query && typeof query.get === 'function') return query;
  return {
    get(key) {
      if (!query || !Object.hasOwn(query, key)) return null;
      const value = query[key];
      return Array.isArray(value) ? value[0] : value;
    },
  };
}

function parseQuery(rawQuery) {
  try {
    return parseMetricsQuery(searchParamsOf(rawQuery || {}));
  } catch (error) {
    if (error instanceof HttpError) {
      const field = String(error.extra?.code || '').replace(/^invalid_/, '') || 'metrics';
      throw invalid(field);
    }
    throw error;
  }
}

function cacheKey(kind, id, args, entity) {
  if (kind === 'monitor') {
    const type = typeof entity?.type === 'string' ? entity.type : 'unknown';
    const version = Number(entity?.target_version);
    return `monitor:${type}:${Number.isSafeInteger(version) ? version : 0}:${id}:${args.range}:${args.effectiveStep}`;
  }
  return `host:${id}:${args.range}:${args.effectiveStep}`;
}

export function createMetricsServices({ db, crypto, vmConfig, fetchImpl, clock = Date.now }) {
  if (!db) throw new Error('createMetricsServices 需要 db');
  const config = vmConfig || { enabled: false, reason: 'disabled', latencyOffsetSeconds: 10 };
  const cache = createMetricsCache();
  const hostStore = createHostStore({ db });
  const monitorStore = createMonitorStore({ db, crypto });

  function disabledPayload(args) {
    return {
      enabled: false,
      range: args.range,
      step: args.effectiveStep,
      latencyOffsetSeconds: Number(config.latencyOffsetSeconds) || 10,
      series: [],
    };
  }

  function successPayload(args, series) {
    return {
      enabled: true,
      range: args.range,
      step: args.effectiveStep,
      latencyOffsetSeconds: Number(config.latencyOffsetSeconds) || 10,
      series,
    };
  }

  async function run(kind, id, entity, rawQuery) {
    const args = parseQuery(rawQuery);
    if (!config.enabled) return disabledPayload(args);
    const key = cacheKey(kind, id, args, entity);
    const cached = cache.get(key);
    if (cached) return cached;
    try {
      const series =
        kind === 'host'
          ? await queryHostMetrics({ id, args, config, fetchImpl })
          : await queryMonitorMetrics({ id, type: entity.type, args, config, fetchImpl });
      const payload = successPayload(args, series);
      cache.set(key, payload);
      return payload;
    } catch {
      throw new HttpError(503, '长期历史暂不可用', { code: 'vm_unavailable' });
    }
  }

  async function hostMetrics(id, query) {
    const row = hostStore.findHostRowById(Number(id));
    if (!row) throw new HttpError(404, '主机不存在', { code: 'not_found' });
    return run('host', Number(id), row, query);
  }

  async function monitorMetrics(id, query) {
    const row = monitorStore.getMonitorRow(Number(id));
    if (!row) throw new HttpError(404, '监控项不存在', { code: 'not_found' });
    return run('monitor', Number(id), row, query);
  }

  return { hostMetrics, monitorMetrics, cache, config, now: () => Number(clock()) };
}
