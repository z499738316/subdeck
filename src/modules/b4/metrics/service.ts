import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import { createMetricsCache } from '../../vm-metrics/cache.js';
import { parseMetricsQuery } from '../../vm-metrics/query-range.js';
import { queryHostMetrics, queryMonitorMetrics } from '../../vm-metrics/queries.js';
import type { B4Crypto } from '../common/crypto.js';
import type { MonitorRow } from '../monitors/store.js';
import { createMonitorStore } from '../monitors/store.js';
import type { HostRow } from '../hosts/store.js';
import { createHostStore } from '../hosts/store.js';

/*
 * 3.0-B4 长期指标查询（hosts/monitors metrics）。
 *
 * - 先实体存在性（404）再解析参数（422）；
 * - 只接受 range/step 白名单，PromQL 全为固定模板 + 数字 id；
 * - VM 未启用 200 enabled:false 且不调用 VM；不可达 503 unavailable 固定文案；
 * - 缓存每服务实例、key 含 monitor type/target_version；响应 no-store（路由层）。
 */

export interface QueryArgs {
  range: string;
  step: number;
  effectiveStep: number;
  rangeSeconds: number;
}

export interface VmConfig {
  enabled: boolean;
  reason?: string;
  latencyOffsetSeconds?: number;
}

interface QueryInput {
  get?: (key: string) => unknown;
  [key: string]: unknown;
}

interface Payload {
  enabled: boolean;
  range: string;
  step: number;
  latencyOffsetSeconds: number;
  series: unknown[];
}

type Kind = 'host' | 'monitor';
type Entity = HostRow | MonitorRow;

interface Deps {
  db: PlatformDatabase;
  crypto: B4Crypto;
  vmConfig: VmConfig | null;
  fetchImpl: unknown;
  clock?: () => unknown;
}

function invalid(field: string): HttpError {
  return new HttpError(422, `${field} 参数不合法`, {
    code: 'validation_failed',
    fieldErrors: [{ path: `query.${field}`, message: '参数不合法' }],
  });
}

function searchParamsOf(query: QueryInput): QueryInput {
  if (query && typeof query.get === 'function') return query;
  return {
    get(key) {
      if (!query || !Object.hasOwn(query, key)) return null;
      const value = query[key];
      return Array.isArray(value) ? value[0] : value;
    },
  };
}

function parseQuery(rawQuery: QueryInput): QueryArgs {
  try {
    return parseMetricsQuery(searchParamsOf(rawQuery || {}));
  } catch (error) {
    if (error instanceof HttpError) {
      // HttpError 由未迁移 JS 定义；extra 形状在错误出口已固定，这里只读 code 前缀。
      const field =
        String((error as { extra?: { code?: unknown } }).extra?.code || '').replace(
          /^invalid_/,
          '',
        ) || 'metrics';
      throw invalid(field);
    }
    throw error;
  }
}

function cacheKey(kind: string, id: number, args: QueryArgs, entity: HostRow | MonitorRow) {
  if (kind === 'monitor') {
    const type = typeof entity?.type === 'string' ? entity.type : 'unknown';
    const version = Number(entity?.target_version);
    return `monitor:${type}:${Number.isSafeInteger(version) ? version : 0}:${id}:${args.range}:${args.effectiveStep}`;
  }
  return `host:${id}:${args.range}:${args.effectiveStep}`;
}

export function createMetricsServices({ db, crypto, vmConfig, fetchImpl, clock = Date.now }: Deps) {
  if (!db) throw new Error('createMetricsServices 需要 db');
  const config = vmConfig || { enabled: false, reason: 'disabled', latencyOffsetSeconds: 10 };
  const cache = createMetricsCache();
  const hostStore = createHostStore({ db });
  const monitorStore = createMonitorStore({ db, crypto });

  function disabledPayload(args: QueryArgs): Payload {
    return {
      enabled: false,
      range: args.range,
      step: args.effectiveStep,
      latencyOffsetSeconds: Number(config.latencyOffsetSeconds) || 10,
      series: [],
    };
  }

  function successPayload(args: QueryArgs, series: unknown[]): Payload {
    return {
      enabled: true,
      range: args.range,
      step: args.effectiveStep,
      latencyOffsetSeconds: Number(config.latencyOffsetSeconds) || 10,
      series,
    };
  }

  async function run(kind: Kind, id: number, entity: Entity, rawQuery: QueryInput) {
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

  async function hostMetrics(id: unknown, query: QueryInput): Promise<Payload> {
    const row = hostStore.findHostRowById(Number(id));
    if (!row) throw new HttpError(404, '主机不存在', { code: 'not_found' });
    return run('host', Number(id), row, query);
  }

  async function monitorMetrics(id: unknown, query: QueryInput): Promise<Payload> {
    const row = monitorStore.getMonitorRow(Number(id));
    if (!row) throw new HttpError(404, '监控项不存在', { code: 'not_found' });
    return run('monitor', Number(id), row, query);
  }

  return { hostMetrics, monitorMetrics, cache, config, now: () => Number(clock()) };
}
