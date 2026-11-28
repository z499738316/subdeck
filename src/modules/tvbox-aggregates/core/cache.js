import { db, findResourceById } from '../../../db.js';
import { sha1 } from '../../../infra/crypto.js';
import { normalizeTvboxSpec, parseTvboxSpecContent } from '../../../tvbox.js';

/*
 * TVBox 聚合缓存（S6-6b-2 自 src/tvbox-aggregates.js 移出）。
 *
 * 缓存分两层：内存（按 spec 签名和 TTL 命中）与 SQLite（重启后仍可立即返回上次成功
 * 结果）。兼容单仓输出只在内存缓存，不占用 aggregate_tvbox_cache。4 个 Map 单例、
 * 5 处 SQL 文本/占位符与 base 逐字一致。
 */
const memory = new Map();
const inflight = new Map();
const mergedMemory = new Map();
const mergedInflight = new Map();

export function parseAggregateSpec(aggregate) {
  const raw = aggregate?.config ?? {};
  if (typeof raw === 'string') {
    return parseTvboxSpecContent(raw);
  }
  return normalizeTvboxSpec(raw);
}

/** 只读取 revision，避免这里反向依赖 aggregates.js 形成循环导入。 */
export function currentAggregateRevision(aggregateId) {
  const row = db.prepare('SELECT revision FROM aggregates WHERE id = ?').get(Number(aggregateId));
  return row ? Number(row.revision) : null;
}

export function readCache(aggregateId) {
  return (
    db
      .prepare('SELECT * FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
      .get(Number(aggregateId)) || null
  );
}

export function writeCache(aggregateId, content, signature, cachedAt) {
  db.prepare(
    `INSERT INTO aggregate_tvbox_cache
      (aggregate_id, content, cached_at, signature, last_error)
     VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(aggregate_id) DO UPDATE SET
       content = excluded.content,
       cached_at = excluded.cached_at,
       signature = excluded.signature,
       last_error = NULL`,
  ).run(Number(aggregateId), content, cachedAt, signature);
}

export function markCacheError(aggregateId, message) {
  db.prepare('UPDATE aggregate_tvbox_cache SET last_error = ? WHERE aggregate_id = ?').run(
    String(message).slice(0, 1000),
    Number(aggregateId),
  );
}

function customResourceSignature(spec) {
  return spec.customResourceIds.map((id) => {
    const resource = findResourceById(id);
    return resource
      ? {
          id: resource.id,
          revision: resource.revision,
          enabled: resource.enabled,
          kind: resource.kind,
        }
      : { id, missing: true };
  });
}

// 生成器版本：旧缓存 body 可能含资源直链/旧 token，升级签名后旧行一律不命中；
// 迁移同时清空 aggregate_tvbox_cache，双保险（S-15）。
const TVBOX_INDEX_GENERATOR = 'tvbox-index-v2';

export function cacheSignature(spec, publicBaseUrl, aggregate = null) {
  return sha1(
    JSON.stringify({
      generator: TVBOX_INDEX_GENERATOR,
      aggregate: aggregate
        ? {
            id: Number(aggregate.id) || 0,
            slug: String(aggregate.slug || ''),
            accessToken: String(aggregate.accessToken || ''),
            revision: Number(aggregate.revision) || 0,
          }
        : null,
      spec: spec.value,
      customResources: customResourceSignature(spec.value),
      publicBaseUrl: String(publicBaseUrl || '').replace(/\/+$/, ''),
    }),
  );
}

export function cacheIsFresh(row, signature, ttlMs) {
  if (!row || !row.content || row.signature !== signature) return false;
  const at = Date.parse(row.cached_at);
  return Number.isFinite(at) && Date.now() - at < ttlMs;
}

export function staleEntry(row, signature, warnings, sourceErrors) {
  return {
    body: row.content,
    cachedAt: row.cached_at,
    stale: true,
    cache: 'stale',
    stats: null,
    warnings,
    sourceErrors,
  };
}

export function getTvboxCacheInfo(aggregateId) {
  const row = readCache(aggregateId);
  if (!row) return null;
  return {
    bytes: Buffer.byteLength(row.content, 'utf8'),
    cachedAt: row.cached_at,
    lastError: row.last_error || '',
  };
}

export function clearTvboxCache(aggregateId) {
  memory.delete(Number(aggregateId));
  mergedMemory.delete(Number(aggregateId));
  db.prepare('DELETE FROM aggregate_tvbox_cache WHERE aggregate_id = ?').run(Number(aggregateId));
}

export { inflight, memory, mergedInflight, mergedMemory };
