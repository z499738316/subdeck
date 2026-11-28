import { findResourceById } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import {
  cacheIsFresh,
  cacheSignature,
  currentAggregateRevision,
  inflight,
  markCacheError,
  memory,
  parseAggregateSpec,
  readCache,
  staleEntry,
  writeCache,
} from './cache.js';
import { buildTvboxIndex } from './shared-deps.js';

/*
 * TVBox 多仓索引输出（S6-6b-2 自 src/tvbox-aggregates.js 移出；base 85 行按原求值
 * 顺序/异常文案/返回键序分段 ≤60）。成功构建写缓存；读取本地资源失败时优先返回
 * 同 spec 的上一次成功结果，避免客户端突然拿到空配置；inflight 同 key 复用。
 */

/**
 * 生成公开链接的内容。成功构建会写入缓存；读取本地资源失败时优先返回
 * 同 spec 的上一次成功结果，避免客户端突然拿到空配置。
 */
export async function buildTvboxAggregateBody(
  aggregate,
  { force = false, publicBaseUrl = '' } = {},
) {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(spec, publicBaseUrl, aggregate);
  const ttlMs = spec.value.options.cacheTtl * 1000;
  const now = Date.now();

  if (!force) {
    const cached = readCachedEntry(aggregate.id, signature, ttlMs, now);
    if (cached) return cached;
  }

  const inflightKey = `${aggregate.id}:${signature}:${force ? 'force' : 'normal'}`;
  let task = inflight.get(inflightKey);
  if (!task) {
    task = buildAggregateEntry({ aggregate, spec, signature, force, publicBaseUrl });
    inflight.set(inflightKey, task);
  }

  try {
    return await task;
  } finally {
    if (inflight.get(inflightKey) === task) inflight.delete(inflightKey);
  }
}

function readCachedEntry(aggregateId, signature, ttlMs, now) {
  const hit = memory.get(aggregateId);
  if (hit && hit.signature === signature && now - hit.at < ttlMs) {
    return { ...hit, cache: hit.stale ? 'stale' : 'memory' };
  }
  const dbHit = readCache(aggregateId);
  if (cacheIsFresh(dbHit, signature, ttlMs)) {
    const entry = {
      body: dbHit.content,
      cachedAt: dbHit.cached_at,
      stale: false,
      cache: 'sqlite',
      stats: null,
      warnings: [],
      sourceErrors: [],
    };
    memory.set(aggregateId, { ...entry, signature, at: now });
    return entry;
  }
  return null;
}

async function buildAggregateEntry({ aggregate, spec, signature, force, publicBaseUrl }) {
  try {
    const result = buildTvboxIndex(spec.value, {
      resolveResource: findResourceById,
      publicBaseUrl,
      aggregate,
    });

    const previous = readCache(aggregate.id);
    const stillCurrent = currentAggregateRevision(aggregate.id) === aggregate.revision;
    const cachedAt =
      previous && previous.content === result.body ? previous.cached_at : new Date().toISOString();
    if (stillCurrent) writeCache(aggregate.id, result.body, signature, cachedAt);

    const entry = {
      body: result.body,
      cachedAt,
      stale: false,
      cache: 'fresh',
      stats: result.stats,
      warnings: result.warnings,
      sourceErrors: result.sourceErrors,
    };
    if (stillCurrent) memory.set(aggregate.id, { ...entry, signature, at: Date.now() });
    return entry;
  } catch (err) {
    if (force) throw err;
    const row = readCache(aggregate.id);
    if (row?.content && row.signature === signature) {
      markCacheError(aggregate.id, err instanceof Error ? err.message : String(err));
      return staleEntry(row, signature, [err instanceof Error ? err.message : String(err)], []);
    }
    throw err;
  }
}
