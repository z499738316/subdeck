/*
 * B6a TVBox 公开输出：多仓索引 + 兼容单仓。
 * 与旧 modules/tvbox-aggregates/core/{aggregate-body,merged-body,cache}.js 同口径，
 * 依赖注入 3.0 db 与资源解析；缓存仍写 aggregate_tvbox_cache（3.0 schema）。
 */
import { HttpError } from '../../../infra/errors.js';
import { buildTvboxIndex } from '../../b3b/aggregates/tvbox-index/build.js';
import {
  buildTvboxConfig,
  normalizeTvboxSpec,
  parseTvboxSpecContent,
} from '../../tvbox/core/index.js';
import { sha1 } from './util.js';

const TVBOX_INDEX_GENERATOR = 'tvbox-index-v2';
const memory = new Map();
const inflight = new Map();
const mergedMemory = new Map();
const mergedInflight = new Map();

export function parseAggregateSpec(aggregate) {
  const raw = aggregate?.config ?? {};
  if (typeof raw === 'string') return parseTvboxSpecContent(raw);
  return normalizeTvboxSpec(raw);
}

function readCache(ctx, aggregateId) {
  return (
    ctx.db
      .prepare('SELECT * FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
      .get(Number(aggregateId)) || null
  );
}

function writeCache(ctx, aggregateId, content, signature, cachedAt) {
  ctx.db
    .prepare(
      `INSERT INTO aggregate_tvbox_cache
      (aggregate_id, content, cached_at, signature, last_error)
     VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(aggregate_id) DO UPDATE SET
       content = excluded.content,
       cached_at = excluded.cached_at,
       signature = excluded.signature,
       last_error = NULL`,
    )
    .run(Number(aggregateId), content, cachedAt, signature);
}

function markCacheError(ctx, aggregateId, message) {
  ctx.db
    .prepare('UPDATE aggregate_tvbox_cache SET last_error = ? WHERE aggregate_id = ?')
    .run(String(message).slice(0, 1000), Number(aggregateId));
}

function currentRevision(ctx, aggregateId) {
  const row = ctx.db
    .prepare('SELECT revision FROM aggregates WHERE id = ?')
    .get(Number(aggregateId));
  return row ? Number(row.revision) : null;
}

function customResourceSignature(ctx, spec) {
  return spec.customResourceIds.map((id) => {
    const resource = ctx.resolveResource(id);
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

function cacheSignature(ctx, spec, publicBaseUrl, aggregate = null) {
  return sha1(
    JSON.stringify({
      generator: TVBOX_INDEX_GENERATOR,
      aggregate: aggregate
        ? {
            id: Number(aggregate.id) || 0,
            slug: String(aggregate.slug || ''),
            accessToken: String(aggregate.accessToken || ''),
            accessKeyId: Number(aggregate.accessKeyId) || 0,
            revision: Number(aggregate.revision) || 0,
          }
        : null,
      spec: spec.value,
      customResources: customResourceSignature(ctx, spec.value),
      publicBaseUrl: String(publicBaseUrl || '').replace(/\/+$/, ''),
    }),
  );
}

function cacheIsFresh(row, signature, ttlMs) {
  if (!row || !row.content || row.signature !== signature) return false;
  const at = Date.parse(row.cached_at);
  return Number.isFinite(at) && Date.now() - at < ttlMs;
}

function staleEntry(row, warnings, sourceErrors) {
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

function readCachedEntry(ctx, aggregateId, signature, ttlMs, now) {
  const hit = memory.get(aggregateId);
  if (hit && hit.signature === signature && now - hit.at < ttlMs) {
    return { ...hit, cache: hit.stale ? 'stale' : 'memory' };
  }
  const dbHit = readCache(ctx, aggregateId);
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

async function buildAggregateEntry(ctx, { aggregate, spec, signature, force, publicBaseUrl }) {
  try {
    const result = buildTvboxIndex(spec.value, {
      resolveResource: ctx.resolveResource,
      publicBaseUrl,
      aggregate,
    });
    const previous = readCache(ctx, aggregate.id);
    const stillCurrent = currentRevision(ctx, aggregate.id) === aggregate.revision;
    const cachedAt =
      previous && previous.content === result.body ? previous.cached_at : new Date().toISOString();
    if (stillCurrent) writeCache(ctx, aggregate.id, result.body, signature, cachedAt);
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
    const row = readCache(ctx, aggregate.id);
    if (row?.content && row.signature === signature) {
      const message = err instanceof Error ? err.message : String(err);
      markCacheError(ctx, aggregate.id, message);
      return staleEntry(row, [message], []);
    }
    throw err;
  }
}

async function buildAggregateBody(ctx, aggregate, { force = false, publicBaseUrl = '' } = {}) {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(ctx, spec, publicBaseUrl, aggregate);
  const ttlMs = spec.value.options.cacheTtl * 1000;
  const now = Date.now();
  if (!force) {
    const cached = readCachedEntry(ctx, aggregate.id, signature, ttlMs, now);
    if (cached) return cached;
  }
  const inflightKey = `${aggregate.id}:${signature}:${force ? 'force' : 'normal'}`;
  let task = inflight.get(inflightKey);
  if (!task) {
    task = buildAggregateEntry(ctx, { aggregate, spec, signature, force, publicBaseUrl });
    inflight.set(inflightKey, task);
  }
  try {
    return await task;
  } finally {
    if (inflight.get(inflightKey) === task) inflight.delete(inflightKey);
  }
}

async function buildMergedEntry(ctx, { aggregate, spec, signature }) {
  try {
    const result = await buildTvboxConfig(spec.value, { resolveResource: ctx.resolveResource });
    const body = `${JSON.stringify(result.config)}\n`;
    const previous = mergedMemory.get(aggregate.id);
    const entry = {
      body,
      cachedAt:
        previous?.signature === signature && previous.body === body
          ? previous.cachedAt
          : new Date().toISOString(),
      stale: false,
      cache: 'fresh',
      stats: result.stats,
      warnings: result.warnings,
      sourceErrors: result.sourceErrors,
    };
    mergedMemory.set(aggregate.id, { ...entry, signature, at: Date.now() });
    return entry;
  } catch (err) {
    const hit = mergedMemory.get(aggregate.id);
    if (hit?.signature === signature && hit.body) {
      return {
        ...hit,
        stale: true,
        cache: 'stale',
        sourceErrors: [err instanceof Error ? err.message : String(err)],
      };
    }
    throw err;
  }
}

async function buildMergedBody(ctx, aggregate, { force = false } = {}) {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(ctx, spec, 'single');
  const ttlMs = spec.value.options.cacheTtl * 1000;
  const now = Date.now();
  if (!force) {
    const hit = mergedMemory.get(aggregate.id);
    if (hit && hit.signature === signature && now - hit.at < ttlMs) {
      return { ...hit, cache: hit.stale ? 'stale' : 'memory' };
    }
  }
  let task = mergedInflight.get(signature);
  if (!task) {
    task = buildMergedEntry(ctx, { aggregate, spec, signature });
    mergedInflight.set(signature, task);
  }
  try {
    return await task;
  } finally {
    if (mergedInflight.get(signature) === task) mergedInflight.delete(signature);
  }
}

export function createTvboxBuilder({ db, resolveResource }) {
  const ctx = { db, resolveResource };
  return {
    buildAggregateBody: (aggregate, options) => buildAggregateBody(ctx, aggregate, options),
    buildMergedBody: (aggregate, options) => buildMergedBody(ctx, aggregate, options),
  };
}
