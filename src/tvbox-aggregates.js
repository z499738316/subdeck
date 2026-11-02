import { db, findResourceById } from './db.js';
import { sha1 } from './crypto.js';
import { HttpError } from './errors.js';
import {
  buildTvboxConfig,
  normalizeTvboxSpec,
  parseTvboxSpecContent,
} from './tvbox.js';

/**
 * TVBox 聚合缓存。
 *
 * 公开链接只对应 aggregates 表中的一条 kind='tvbox' 配置；源的增删改都只
 * 改动这条聚合的 config，因此客户端使用的 URL 始终保持不变。
 *
 * 缓存分两层：
 *  - 内存：按 spec 签名和 TTL 命中，避免热点请求反复拉取远端；
 *  - SQLite：服务重启后仍可立即返回上一次成功结果，并在上游全部失败时兜底。
 */
const memory = new Map();
const inflight = new Map();

function parseAggregateSpec(aggregate) {
  const raw = aggregate?.config ?? {};
  if (typeof raw === 'string') {
    return parseTvboxSpecContent(raw);
  }
  const parsed = normalizeTvboxSpec(raw);
  return parsed;
}

/** 只读取 revision，避免这里反向依赖 aggregates.js 形成循环导入。 */
function currentAggregateRevision(aggregateId) {
  const row = db
    .prepare('SELECT revision FROM aggregates WHERE id = ?')
    .get(Number(aggregateId));
  return row ? Number(row.revision) : null;
}

function readCache(aggregateId) {
  return (
    db
      .prepare('SELECT * FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
      .get(Number(aggregateId)) || null
  );
}

function writeCache(aggregateId, content, signature, cachedAt) {
  db.prepare(
    `INSERT INTO aggregate_tvbox_cache
      (aggregate_id, content, cached_at, signature, last_error)
     VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(aggregate_id) DO UPDATE SET
       content = excluded.content,
       cached_at = excluded.cached_at,
       signature = excluded.signature,
       last_error = NULL`
  ).run(Number(aggregateId), content, cachedAt, signature);
}

function markCacheError(aggregateId, message) {
  db.prepare('UPDATE aggregate_tvbox_cache SET last_error = ? WHERE aggregate_id = ?').run(
    String(message).slice(0, 1000),
    Number(aggregateId)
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

function cacheSignature(spec) {
  return sha1(
    JSON.stringify({
      spec: spec.value,
      customResources: customResourceSignature(spec.value),
    })
  );
}

function cacheIsFresh(row, signature, ttlMs) {
  if (!row || !row.content || row.signature !== signature) return false;
  const at = Date.parse(row.cached_at);
  return Number.isFinite(at) && Date.now() - at < ttlMs;
}

function errorSummary(sourceErrors) {
  return sourceErrors.map((error) => `${error.name}: ${error.message}`).join('；').slice(0, 1000);
}

function staleEntry(row, signature, warnings, sourceErrors) {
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

/**
 * 生成公开链接的内容。成功构建会写入缓存；上游部分失败时优先返回同
 * spec 的上一次成功结果，避免客户端突然拿到残缺配置。
 */
export async function buildTvboxAggregateBody(aggregate, { force = false } = {}) {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(spec);
  const ttlMs = spec.value.options.cacheTtl * 1000;
  const now = Date.now();

  if (!force) {
    const hit = memory.get(aggregate.id);
    if (hit && hit.signature === signature && now - hit.at < ttlMs) {
      return { ...hit, cache: hit.stale ? 'stale' : 'memory' };
    }
    const dbHit = readCache(aggregate.id);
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
      memory.set(aggregate.id, { ...entry, signature, at: now });
      return entry;
    }
  }

  const inflightKey = `${aggregate.id}:${signature}:${force ? 'force' : 'normal'}`;
  let task = inflight.get(inflightKey);
  if (!task) {
    task = (async () => {
      const result = await buildTvboxConfig(spec.value, { resolveResource: findResourceById });

      if (result.criticalErrors.length && force) {
        throw new HttpError(502, `部分 TVBox 源加载失败：${errorSummary(result.sourceErrors)}`, {
          sourceErrors: result.sourceErrors,
          warnings: result.warnings,
        });
      }

      const previous = readCache(aggregate.id);
      const stillCurrent = currentAggregateRevision(aggregate.id) === aggregate.revision;

      if (
        result.criticalErrors.length &&
        previous?.content &&
        previous.signature === signature
      ) {
        if (stillCurrent) markCacheError(aggregate.id, errorSummary(result.sourceErrors));
        const entry = staleEntry(
          previous,
          signature,
          result.warnings,
          result.sourceErrors
        );
        memory.set(aggregate.id, { ...entry, signature, at: Date.now() });
        return entry;
      }

      const body = JSON.stringify(result.config);
      const cachedAt =
        previous && previous.content === body ? previous.cached_at : new Date().toISOString();
      if (stillCurrent) writeCache(aggregate.id, body, signature, cachedAt);

      const entry = {
        body,
        cachedAt,
        stale: false,
        cache: 'fresh',
        stats: result.stats,
        warnings: result.warnings,
        sourceErrors: result.sourceErrors,
      };
      if (stillCurrent) memory.set(aggregate.id, { ...entry, signature, at: Date.now() });
      return entry;
    })();

    inflight.set(inflightKey, task);
  }

  try {
    return await task;
  } catch (err) {
    if (force) throw err;
    const row = readCache(aggregate.id);
    if (row?.content && row.signature === signature) {
      if (!(err instanceof HttpError && err.status === 400)) {
        markCacheError(aggregate.id, err instanceof Error ? err.message : String(err));
      }
      return staleEntry(row, signature, [err instanceof Error ? err.message : String(err)], []);
    }
    throw err;
  } finally {
    if (inflight.get(inflightKey) === task) inflight.delete(inflightKey);
  }
}

/** 后台“测试合并”：只构建，不写缓存，不改公开链接。 */
export async function previewTvboxAggregate(input) {
  let parsed;
  if (typeof input === 'string') {
    parsed = parseTvboxSpecContent(input);
  } else {
    parsed = normalizeTvboxSpec(input || {});
  }
  if (parsed.errors.length) {
    throw new HttpError(400, parsed.errors[0], {
      errors: parsed.errors,
      warnings: parsed.warnings,
    });
  }

  const result = await buildTvboxConfig(parsed.value, { resolveResource: findResourceById });
  return {
    stats: result.stats,
    warnings: result.warnings,
    sourceErrors: result.sourceErrors,
    sources: result.sources,
    bytes: Buffer.byteLength(JSON.stringify(result.config), 'utf8'),
    sampleSites: result.config.sites.slice(0, 8).map((site) => ({
      key: site.key,
      name: site.name,
      jar: Boolean(site.jar),
    })),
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
  db.prepare('DELETE FROM aggregate_tvbox_cache WHERE aggregate_id = ?').run(Number(aggregateId));
}
