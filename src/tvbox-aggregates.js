import { db, findResourceById } from './db.js';
import { sha1 } from './crypto.js';
import { HttpError } from './errors.js';
import {
  buildTvboxConfig,
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  normalizeTvboxSpec,
  parseTvboxJson,
  parseTvboxSpecContent,
  validateTvboxConfig,
} from './tvbox.js';

/**
 * TVBox 聚合缓存。
 *
 * 聚合输出的是多仓索引（urls），不是合并后的线路配置。每个 urls 项都是
 * 一个可被 TVBox 客户端直接拉取的 TVBox 单资源地址：
 *  - 多仓型 TVBox 源展开其中的 urls；
 *  - 单配置 TVBox 源使用 Sub-Deck 自己的公开地址；
 *  - 旧版聚合里保存的远程地址也会原样输出，保证升级后链接不失效。
 *
 * 缓存分两层：
 *  - 内存：按 spec 签名和 TTL 命中；
 *  - SQLite：服务重启后仍可立即返回上一次成功结果。
 */
const memory = new Map();
const inflight = new Map();
// 兼容单仓输出只在内存缓存：主链接仍以多仓索引为准，单仓结果体积较大，
// 不占用 aggregate_tvbox_cache，避免两种格式互相覆盖。
const mergedMemory = new Map();
const mergedInflight = new Map();

function parseAggregateSpec(aggregate) {
  const raw = aggregate?.config ?? {};
  if (typeof raw === 'string') {
    return parseTvboxSpecContent(raw);
  }
  return normalizeTvboxSpec(raw);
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

function cacheSignature(spec, publicBaseUrl) {
  return sha1(
    JSON.stringify({
      spec: spec.value,
      customResources: customResourceSignature(spec.value),
      publicBaseUrl: String(publicBaseUrl || '').replace(/\/+$/, ''),
    })
  );
}

function cacheIsFresh(row, signature, ttlMs) {
  if (!row || !row.content || row.signature !== signature) return false;
  const at = Date.parse(row.cached_at);
  return Number.isFinite(at) && Date.now() - at < ttlMs;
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

function publicResourceUrl(resource, publicBaseUrl) {
  const base = String(publicBaseUrl || '').replace(/\/+$/, '');
  const path = `/tvbox/${encodeURIComponent(resource.slug)}.json`;
  const url = base ? `${base}${path}` : path;
  if (!resource.accessToken) return url;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(resource.accessToken)}`;
}

function normalizeEntryUrl(rawUrl, name) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`「${name}」的地址不合法`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`「${name}」只支持 http/https 地址`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`「${name}」的地址不能包含账号密码`);
  }
  parsed.hash = '';
  return parsed.href;
}

/**
 * 生成 TVBox 多仓索引。只读取本地资源，不访问任何上游地址。
 *
 * @returns {{ config: { urls: Array<{ name: string, url: string }> }, entries: Array<object>, stats: object, warnings: string[], sourceErrors: object[], sources: object[] }}
 */
export function buildTvboxIndex(spec, { resolveResource, publicBaseUrl = '' } = {}) {
  const normalized = normalizeTvboxSpec(spec);
  if (normalized.errors.length) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      warnings: normalized.warnings,
    });
  }

  const value = normalized.value;
  const warnings = [...normalized.warnings];
  const sourceErrors = [];
  const entries = [];
  const sources = [];
  const seenUrls = new Set();
  let selectedResources = 0;
  let enabledResources = 0;
  let singleResources = 0;
  let multiRepoResources = 0;
  let multiRepoChildren = 0;

  const addEntry = (name, rawUrl, meta = {}) => {
    const safeName = String(name || '').trim().slice(0, 80) || 'TVBox 源';
    let url;
    try {
      url = normalizeEntryUrl(rawUrl, safeName);
    } catch (err) {
      sourceErrors.push({ name: safeName, message: err.message });
      return false;
    }
    if (seenUrls.has(url)) {
      warnings.push(`「${safeName}」与前面的地址重复，已跳过：${url}`);
      return false;
    }
    seenUrls.add(url);
    entries.push({ name: safeName, url, ...meta });
    return true;
  };

  for (const id of value.customResourceIds) {
    selectedResources += 1;
    if (typeof resolveResource !== 'function') {
      sourceErrors.push({ name: `TVBox 源 #${id}`, message: '当前环境无法读取本地资源' });
      continue;
    }

    let resource;
    try {
      resource = resolveResource(id);
    } catch (err) {
      sourceErrors.push({
        name: `TVBox 源 #${id}`,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    if (!resource) {
      sourceErrors.push({ name: `TVBox 源 #${id}`, message: '资源不存在' });
      continue;
    }
    if (resource.kind !== 'tvbox_json') {
      sourceErrors.push({ name: resource.name, message: '引用的资源不是 TVBox 源' });
      continue;
    }
    if (!resource.enabled) {
      warnings.push(`「${resource.name}」已停用，已跳过`);
      sources.push({
        name: resource.name,
        kind: 'resource',
        enabled: false,
        multiRepo: false,
        urls: 0,
        bytes: Buffer.byteLength(resource.content || '', 'utf8'),
      });
      continue;
    }

    enabledResources += 1;
    let parsed;
    try {
      parsed = parseTvboxJson(resource.content, `TVBox 源「${resource.name}」`);
    } catch (err) {
      sourceErrors.push({
        name: resource.name,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const bytes = Buffer.byteLength(resource.content || '', 'utf8');
    if (isTvboxMultiRepo(parsed)) {
      multiRepoResources += 1;
      const childWarnings = [];
      const children = normalizeTvboxMultiRepoUrls(parsed.urls, {
        baseUrl: resource.sourceUrl || '',
        label: `TVBox 源「${resource.name}」`,
        warnings: childWarnings,
      });
      warnings.push(...childWarnings);

      let added = 0;
      for (const child of children) {
        if (
          addEntry(child.name, child.url, {
            kind: 'resource',
            resourceId: resource.id,
            resourceName: resource.name,
            multiRepo: true,
          })
        ) {
          added += 1;
        }
      }
      multiRepoChildren += added;
      if (!added) {
        sourceErrors.push({
          name: resource.name,
          message: '多仓中没有可用的单资源地址',
        });
      }
      sources.push({
        name: resource.name,
        kind: 'resource',
        enabled: true,
        multiRepo: true,
        urls: added,
        bytes,
      });
      continue;
    }

    try {
      validateTvboxConfig(parsed, `TVBox 源「${resource.name}」`);
    } catch (err) {
      sourceErrors.push({
        name: resource.name,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    singleResources += 1;
    const url = publicResourceUrl(resource, publicBaseUrl);
    if (!/^https?:\/\//i.test(url)) {
      sourceErrors.push({
        name: resource.name,
        message: '无法生成公开地址，请先配置公开访问地址',
      });
      continue;
    }
    if (addEntry(resource.name, url, {
      kind: 'resource',
      resourceId: resource.id,
      resourceName: resource.name,
      multiRepo: false,
    })) {
      if (resource.accessToken) {
        warnings.push(`「${resource.name}」启用了访问密钥，多仓地址中会包含该密钥`);
      }
    }
    sources.push({
      name: resource.name,
      kind: 'resource',
      enabled: true,
      multiRepo: false,
      urls: 1,
      bytes,
    });
  }

  /*
   * 旧版聚合允许直接在聚合里填写远程地址。字段已从界面移除，但已有配置
   * 仍然原样输出，避免升级后公开链接少源。
   */
  for (const source of value.sources) {
    if (!source.enabled) continue;
    if (
      addEntry(source.name, source.url, {
        kind: 'remote',
        resourceName: '',
        multiRepo: false,
      })
    ) {
      sources.push({
        name: source.name,
        kind: 'remote',
        enabled: true,
        multiRepo: false,
        urls: 1,
        bytes: 0,
      });
    }
  }

  if (value.custom) {
    warnings.push('内联自定义配置无法转换为多仓地址，已跳过');
  }

  for (const error of sourceErrors) {
    warnings.push(`${error.name}：${error.message}`);
  }

  if (!entries.length) {
    const message = sourceErrors.length
      ? '没有可用的 TVBox 多仓地址'
      : '没有启用中的 TVBox 源';
    throw new HttpError(502, message, {
      errors: [message, ...sourceErrors.map((error) => `${error.name}：${error.message}`)],
      warnings,
      sourceErrors,
    });
  }

  const config = {
    urls: entries.map((entry) => ({ name: entry.name, url: entry.url })),
  };
  const body = JSON.stringify(config);
  const stats = {
    sources: sources.length,
    resources: selectedResources,
    enabledResources,
    singleResources,
    multiRepoResources,
    multiRepoChildren,
    urls: entries.length,
    bytes: Buffer.byteLength(body, 'utf8'),
    sourceErrors: sourceErrors.length,
  };

  return { config, body, entries, stats, warnings, sourceErrors, sources };
}

/**
 * 生成公开链接的内容。成功构建会写入缓存；读取本地资源失败时优先返回
 * 同 spec 的上一次成功结果，避免客户端突然拿到空配置。
 */
export async function buildTvboxAggregateBody(
  aggregate,
  { force = false, publicBaseUrl = '' } = {}
) {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(spec, publicBaseUrl);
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
      try {
        const result = buildTvboxIndex(spec.value, {
          resolveResource: findResourceById,
          publicBaseUrl,
        });

        const previous = readCache(aggregate.id);
        const stillCurrent = currentAggregateRevision(aggregate.id) === aggregate.revision;
        const cachedAt =
          previous && previous.content === result.body
            ? previous.cached_at
            : new Date().toISOString();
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
    })();

    inflight.set(inflightKey, task);
  }

  try {
    return await task;
  } finally {
    if (inflight.get(inflightKey) === task) inflight.delete(inflightKey);
  }
}

/**
 * 兼容单仓输出。部分旧版影视仓 / TVBox 只认 sites、lives，不支持 urls
 * 多仓；主链接保持多仓索引不变，通过 ?format=single 提供合并后的单仓。
 */
export async function buildTvboxMergedBody(aggregate, { force = false } = {}) {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(spec, 'single');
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
    task = (async () => {
      try {
        const result = await buildTvboxConfig(spec.value, {
          resolveResource: findResourceById,
        });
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
    })();
    mergedInflight.set(signature, task);
  }

  try {
    return await task;
  } finally {
    if (mergedInflight.get(signature) === task) mergedInflight.delete(signature);
  }
}

/** “预览多仓”：只构建，不写缓存，不改公开链接。 */
export function previewTvboxAggregate(input, publicBaseUrl = '') {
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

  const result = buildTvboxIndex(parsed.value, {
    resolveResource: findResourceById,
    publicBaseUrl,
  });
  return {
    config: result.config,
    urls: result.entries.map((entry) => ({
      name: entry.name,
      url: entry.url,
      resourceName: entry.resourceName || '',
      multiRepo: Boolean(entry.multiRepo),
    })),
    stats: result.stats,
    warnings: result.warnings,
    sourceErrors: result.sourceErrors,
    sources: result.sources,
    bytes: result.stats.bytes,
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
