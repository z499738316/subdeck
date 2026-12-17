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
import type { PublicResource } from './access.js';

const TVBOX_INDEX_GENERATOR = 'tvbox-index-v2';

export interface TvboxAggregateLike {
  id: number;
  slug?: string;
  accessToken?: string | null;
  accessKeyId?: number;
  revision?: number;
  updatedAt?: string;
  config?: unknown;
}

export interface TvboxSpecValue {
  [key: string]: unknown;
  options: { cacheTtl: number };
  customResourceIds: unknown[];
}

export interface ParsedTvboxSpec {
  errors: unknown[];
  warnings: unknown[];
  value: TvboxSpecValue;
}

export interface ContentTvboxRow {
  content?: string;
  cached_at?: string;
  signature?: unknown;
  last_error?: string | null;
  revision?: unknown;
}

interface TvboxStatement {
  get(...args: unknown[]): ContentTvboxRow | undefined;
  run(...args: unknown[]): unknown;
}

export interface TvboxDb {
  prepare(sql: string): TvboxStatement;
}

/** 公开 TVBox 构建结果：cache 为 fresh/memory/sqlite/stale；stats 保留 fresh 摘要。 */
export interface TvboxBuildEntry {
  body: string;
  cachedAt?: string;
  stale: boolean;
  cache: string;
  stats: { urls?: unknown; sites?: number; lives?: number } | null;
  warnings: unknown[];
  sourceErrors: unknown[];
  partial?: boolean;
}

interface TvboxCacheEntry extends TvboxBuildEntry {
  signature: string;
  at: number;
}

export interface TvboxBuilderDeps {
  db: TvboxDb;
  resolveResource: (id: unknown) => PublicResource | null;
  now?: () => number;
}

export interface AggregateBuildOptions {
  force?: boolean;
  publicBaseUrl?: string;
}

export interface MergedBuildOptions {
  force?: boolean;
}

interface TvboxBuildContext {
  db: TvboxDb;
  resolveResource: (id: unknown) => PublicResource | null;
  now: () => number;
  memory: Map<number, TvboxCacheEntry>;
  inflight: Map<string, Promise<TvboxBuildEntry>>;
  mergedMemory: Map<number, TvboxCacheEntry>;
  mergedInflight: Map<string, Promise<TvboxBuildEntry>>;
}

interface AggregateEntryInput {
  aggregate: TvboxAggregateLike;
  spec: ParsedTvboxSpec;
  signature: string;
  force: boolean;
  publicBaseUrl: string;
}

interface MergedEntryInput {
  aggregate: TvboxAggregateLike;
  spec: ParsedTvboxSpec;
  signature: string;
}

export function parseAggregateSpec(
  aggregate: TvboxAggregateLike | null | undefined,
): ParsedTvboxSpec {
  const raw = aggregate?.config ?? {};
  const parsed = typeof raw === 'string' ? parseTvboxSpecContent(raw) : normalizeTvboxSpec(raw);
  // 解析失败时 errors 非空，调用方在两个 build 入口先按既有 500 分支抛错，不会读取 value；
  // 这里给空壳 value 以满足行类型，错误集合与错误分支均不变。
  if (parsed.value === null) {
    return {
      errors: parsed.errors,
      warnings: parsed.warnings,
      value: { options: { cacheTtl: 0 }, customResourceIds: [] },
    };
  }
  return { errors: parsed.errors, warnings: parsed.warnings, value: parsed.value };
}

function readCache(ctx: TvboxBuildContext, aggregateId: unknown): ContentTvboxRow | null {
  return (
    ctx.db
      .prepare('SELECT * FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
      .get(Number(aggregateId)) || null
  );
}

function writeCache(
  ctx: TvboxBuildContext,
  aggregateId: unknown,
  content: string,
  signature: string,
  cachedAt: string,
): void {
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

function sanitizeTvboxError(message: unknown): string {
  const text = String(message ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 剥离控制字符
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[链接]')
    .replace(/\?[^\s]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (text || 'TVBox 聚合生成失败').slice(0, 200);
}

function markCacheError(ctx: TvboxBuildContext, aggregateId: unknown, message: unknown): void {
  ctx.db
    .prepare('UPDATE aggregate_tvbox_cache SET last_error = ? WHERE aggregate_id = ?')
    .run(sanitizeTvboxError(message), Number(aggregateId));
}

function currentRevision(ctx: TvboxBuildContext, aggregateId: unknown): number | null {
  const row = ctx.db
    .prepare('SELECT revision FROM aggregates WHERE id = ?')
    .get(Number(aggregateId));
  return row ? Number(row.revision) : null;
}

function customResourceSignature(ctx: TvboxBuildContext, spec: TvboxSpecValue) {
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

function cacheSignature(
  ctx: TvboxBuildContext,
  spec: ParsedTvboxSpec,
  publicBaseUrl: unknown,
  aggregate: TvboxAggregateLike | null = null,
) {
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

function cacheIsFresh(
  row: ContentTvboxRow | null | undefined,
  signature: string,
  ttlMs: number,
  now: number,
) {
  if (!row || !row.content || row.signature !== signature) return false;
  const at = Date.parse(row.cached_at || '');
  return Number.isFinite(at) && now - at < ttlMs;
}

interface IndexSummary {
  stats: TvboxBuildEntry['stats'];
  warnings: unknown[];
  sourceErrors: unknown[];
  partial: boolean;
}

function summaryFromIndex(result: {
  stats: unknown;
  warnings: unknown[];
  sourceErrors: unknown[];
  partial?: boolean;
}): IndexSummary {
  const sourceErrors = Array.isArray(result.sourceErrors) ? result.sourceErrors : [];
  return {
    stats: result.stats as TvboxBuildEntry['stats'],
    warnings: Array.isArray(result.warnings) ? [...result.warnings] : [],
    sourceErrors: [...sourceErrors],
    partial: Boolean(result.partial) || sourceErrors.length > 0,
  };
}

function fallbackIndexSummary(
  ctx: TvboxBuildContext,
  spec: ParsedTvboxSpec,
  body: string,
): IndexSummary {
  let urls = 0;
  try {
    const parsed = JSON.parse(body) as { urls?: unknown };
    if (Array.isArray(parsed?.urls)) urls = parsed.urls.length;
  } catch {
    /* 缓存损坏时保持 0 */
  }
  const selected = Array.isArray(spec.value.customResourceIds)
    ? spec.value.customResourceIds.length
    : 0;
  let enabled = 0;
  const warnings: unknown[] = [];
  const sourceErrors: unknown[] = [];
  for (const id of spec.value.customResourceIds) {
    const resource = ctx.resolveResource(id);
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
      continue;
    }
    enabled += 1;
  }
  const stats = {
    sources: selected,
    resources: selected,
    enabledResources: enabled,
    singleResources: 0,
    multiRepoResources: 0,
    multiRepoChildren: 0,
    urls,
    bytes: Buffer.byteLength(body, 'utf8'),
    sourceErrors: sourceErrors.length,
    skipped: sourceErrors.length + (selected - enabled),
  };
  return {
    stats,
    warnings,
    sourceErrors,
    partial: sourceErrors.length > 0 || selected > enabled,
  };
}

function summaryForCachedIndex(
  ctx: TvboxBuildContext,
  spec: ParsedTvboxSpec,
  aggregate: TvboxAggregateLike,
  publicBaseUrl: string,
  body: string,
): IndexSummary {
  try {
    const built = buildTvboxIndex(spec.value, {
      resolveResource: ctx.resolveResource,
      publicBaseUrl,
      aggregate,
    });
    return summaryFromIndex(built);
  } catch {
    return fallbackIndexSummary(ctx, spec, body);
  }
}

function staleEntry(row: ContentTvboxRow, summary: IndexSummary): TvboxBuildEntry {
  return {
    // 调用方（buildAggregateEntry）已守卫 row.content 非空；'' 仅为类型收窄。
    body: row.content || '',
    cachedAt: row.cached_at,
    stale: true,
    cache: 'stale',
    stats: summary.stats,
    warnings: summary.warnings,
    sourceErrors: summary.sourceErrors,
    partial: summary.partial,
  };
}

function readCachedEntry(
  ctx: TvboxBuildContext,
  aggregate: TvboxAggregateLike,
  spec: ParsedTvboxSpec,
  signature: string,
  ttlMs: number,
  now: number,
  publicBaseUrl: string,
): TvboxBuildEntry | null {
  const aggregateId = Number(aggregate.id);
  const hit = ctx.memory.get(aggregateId);
  if (hit && hit.signature === signature && now - hit.at < ttlMs) {
    return { ...hit, cache: hit.stale ? 'stale' : 'memory' };
  }
  const dbHit = readCache(ctx, aggregateId);
  // cacheIsFresh 本身对 null/空 content 返回 false；提前返回保持同一结果并让类型收窄。
  if (!dbHit || !dbHit.content) return null;
  if (!cacheIsFresh(dbHit, signature, ttlMs, now)) return null;
  const summary = summaryForCachedIndex(ctx, spec, aggregate, publicBaseUrl, dbHit.content);
  const entry: TvboxBuildEntry = {
    body: dbHit.content,
    cachedAt: dbHit.cached_at,
    stale: false,
    cache: 'sqlite',
    stats: summary.stats,
    warnings: summary.warnings,
    sourceErrors: summary.sourceErrors,
    partial: summary.partial,
  };
  ctx.memory.set(aggregateId, { ...entry, signature, at: now });
  return entry;
}

async function buildAggregateEntry(
  ctx: TvboxBuildContext,
  { aggregate, spec, signature, force, publicBaseUrl }: AggregateEntryInput,
): Promise<TvboxBuildEntry> {
  try {
    const result = buildTvboxIndex(spec.value, {
      resolveResource: ctx.resolveResource,
      publicBaseUrl,
      aggregate,
    });
    const previous = readCache(ctx, aggregate.id);
    const stillCurrent = currentRevision(ctx, aggregate.id) === aggregate.revision;
    const nowMs = ctx.now();
    const cachedAt =
      previous && previous.content === result.body
        ? previous.cached_at || new Date(nowMs).toISOString()
        : new Date(nowMs).toISOString();
    if (stillCurrent) writeCache(ctx, aggregate.id, result.body, signature, cachedAt);
    const entry: TvboxBuildEntry = {
      body: result.body,
      cachedAt,
      stale: false,
      cache: 'fresh',
      stats: result.stats,
      warnings: result.warnings,
      sourceErrors: result.sourceErrors,
      partial: result.partial,
    };
    if (stillCurrent) {
      ctx.memory.set(Number(aggregate.id), { ...entry, signature, at: nowMs });
    }
    return entry;
  } catch (err) {
    if (force) throw err;
    const row = readCache(ctx, aggregate.id);
    if (row && row.content && row.signature === signature) {
      const message = err instanceof Error ? err.message : String(err);
      markCacheError(ctx, aggregate.id, message);
      const memoryHit = ctx.memory.get(Number(aggregate.id));
      const summary =
        memoryHit && memoryHit.signature === signature
          ? {
              stats: memoryHit.stats,
              warnings: [...memoryHit.warnings],
              sourceErrors: [...memoryHit.sourceErrors],
              partial: Boolean(memoryHit.partial),
            }
          : summaryForCachedIndex(ctx, spec, aggregate, publicBaseUrl, row.content);
      return staleEntry(row, summary);
    }
    throw err;
  }
}

async function buildAggregateBody(
  ctx: TvboxBuildContext,
  aggregate: TvboxAggregateLike,
  { force = false, publicBaseUrl = '' }: AggregateBuildOptions = {},
): Promise<TvboxBuildEntry> {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(ctx, spec, publicBaseUrl, aggregate);
  const ttlMs = spec.value.options.cacheTtl * 1000;
  const now = ctx.now();
  if (!force) {
    const cached = readCachedEntry(ctx, aggregate, spec, signature, ttlMs, now, publicBaseUrl);
    if (cached) return cached;
  }
  const inflightKey = `${aggregate.id}:${signature}:${force ? 'force' : 'normal'}`;
  let task = ctx.inflight.get(inflightKey);
  if (!task) {
    task = buildAggregateEntry(ctx, { aggregate, spec, signature, force, publicBaseUrl });
    ctx.inflight.set(inflightKey, task);
  }
  try {
    return await task;
  } finally {
    if (ctx.inflight.get(inflightKey) === task) ctx.inflight.delete(inflightKey);
  }
}

async function buildMergedEntry(
  ctx: TvboxBuildContext,
  { aggregate, spec, signature }: MergedEntryInput,
): Promise<TvboxBuildEntry> {
  try {
    const result = await buildTvboxConfig(spec.value, { resolveResource: ctx.resolveResource });
    const body = `${JSON.stringify(result.config)}\n`;
    const previous = ctx.mergedMemory.get(Number(aggregate.id));
    const nowMs = ctx.now();
    const entry: TvboxBuildEntry = {
      body,
      cachedAt:
        previous?.signature === signature && previous.body === body
          ? previous.cachedAt
          : new Date(nowMs).toISOString(),
      stale: false,
      cache: 'fresh',
      stats: result.stats as TvboxBuildEntry['stats'],
      warnings: result.warnings,
      sourceErrors: result.sourceErrors,
      partial:
        result.sourceErrors.length > 0 ||
        (Array.isArray(result.criticalErrors) && result.criticalErrors.length > 0),
    };
    ctx.mergedMemory.set(Number(aggregate.id), { ...entry, signature, at: nowMs });
    return entry;
  } catch (err) {
    const hit = ctx.mergedMemory.get(Number(aggregate.id));
    if (hit?.signature === signature && hit.body) {
      return {
        ...hit,
        stale: true,
        cache: 'stale',
        warnings: [...hit.warnings],
        sourceErrors: [...hit.sourceErrors],
        stats: hit.stats,
        partial: hit.partial,
      };
    }
    throw err;
  }
}

async function buildMergedBody(
  ctx: TvboxBuildContext,
  aggregate: TvboxAggregateLike,
  { force = false }: MergedBuildOptions = {},
): Promise<TvboxBuildEntry> {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(ctx, spec, 'single', aggregate);
  const ttlMs = spec.value.options.cacheTtl * 1000;
  const now = ctx.now();
  if (!force) {
    const hit = ctx.mergedMemory.get(Number(aggregate.id));
    if (hit && hit.signature === signature && now - hit.at < ttlMs) {
      return { ...hit, cache: hit.stale ? 'stale' : 'memory' };
    }
  }
  let task = ctx.mergedInflight.get(signature);
  if (!task) {
    task = buildMergedEntry(ctx, { aggregate, spec, signature });
    ctx.mergedInflight.set(signature, task);
  }
  try {
    return await task;
  } finally {
    if (ctx.mergedInflight.get(signature) === task) ctx.mergedInflight.delete(signature);
  }
}

export function createTvboxBuilder({ db, resolveResource, now = Date.now }: TvboxBuilderDeps) {
  const ctx: TvboxBuildContext = {
    db,
    resolveResource,
    now,
    memory: new Map(),
    inflight: new Map(),
    mergedMemory: new Map(),
    mergedInflight: new Map(),
  };
  return {
    buildAggregateBody: (aggregate: TvboxAggregateLike, options?: AggregateBuildOptions) =>
      buildAggregateBody(ctx, aggregate, options),
    buildMergedBody: (aggregate: TvboxAggregateLike, options?: MergedBuildOptions) =>
      buildMergedBody(ctx, aggregate, options),
  };
}
