/*
 * B6a 公开订阅内容生成：rules/tvbox/booksource/file/profile/sub。
 * 只复用 3.0 服务与纯渲染核心；不 import 旧 db/旧 aggregates 根模块。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import { buildRulesAggregateContentWithDeps } from '../../b3b/aggregates/config-build/rules-content-core.js';
import { buildFileAggregateContentWithDeps } from '../../b3b/aggregates/config-build/file-content-core.js';
import {
  ALL_MEMBERS_DISABLED_CODE,
  resolveAggregateCollectionWithDeps,
} from '../../b3b/aggregates/config-build/collection-core.js';
import { renderAggregateContent } from '../../b3b/aggregates/config-build/yaml.js';
import {
  mergeBookSources,
  orderBookSourceResources,
  stringifyBookSources,
} from '../../legado/core/index.js';
import { convertRuleSources } from '../../rule-formats/service.js';
import { filterBookSourcesByHealth } from '../../b3c/book-source/health-filter.js';
import { healthMap } from '../../b3c/book-source/rows.js';
import { createResourceAggregateLinks } from '../../../shared/resource-aggregate-links.js';
import { normalizeSubscriptionNames } from '../../b3b/subscription-id.js';
import { RULE_TYPE_PROXY, normalizeRuleType } from '../../legado/rules/index.js';
import { normalizeStrategy } from '../../rule-formats/service.js';
import {
  inspectAggregateContentCache,
  markAggregateContentCacheFailure,
  saveAggregateContentCache,
  touchAggregateContentCache,
} from './cache.js';
import { buildFullConfigContent, type FullConfigContentResult } from './full-config.js';
import type { BuildFullConfigInput } from './full-config.js';
import type { CacheDb, ContentCacheRow, FormatLike, FormatOptions } from './cache.js';
import type {
  PublicAggregate,
  PublicAggregateConfig,
  PublicAggregates,
  PublicProfileRequest,
  PublicResource,
} from './access.js';
import type { createTvboxBuilder } from './tvbox-builder.js';

const BEHAVIORS = ['classical', 'domain', 'ipcidr'];
const FORMATS = ['text', 'yaml'];

type AggregateContentCacheInspection = ReturnType<typeof inspectAggregateContentCache>;

/** catch 变量（unknown）的异常对象边界视图：只读取既有 status/message。 */
function errorLike(err: unknown) {
  return err as { status?: unknown; message?: unknown } | null | undefined;
}

export interface PublicContentResult {
  body: string;
  contentType: string;
  stats: Record<string, unknown>;
  lastModified?: string;
  skipped?: unknown[];
  partial?: boolean;
}

/** profile 结果不含 stats（消费方只读 body/contentType）。 */
interface PublicProfileContentResult {
  body: string;
  contentType: string;
}

export interface PublicSubContentResult {
  body: unknown;
  contentType: string;
  passthrough: boolean;
  cache?: string;
  cacheAgeSeconds?: number;
}

export interface PublicContent {
  buildRules: (aggregate: PublicAggregate) => PublicContentResult;
  buildRuleFormat: (
    aggregate: PublicAggregate,
    format: unknown,
    strategy: unknown,
  ) => PublicContentResult;
  buildBookSource: (aggregate: PublicAggregate) => PublicContentResult;
  buildFile: (aggregate: PublicAggregate) => PublicContentResult;
  buildProfile: (
    aggregate: PublicAggregate,
    baseUrl: unknown,
    request?: PublicProfileRequest | null,
  ) => PublicProfileContentResult;
  buildSub: (
    aggregate: PublicAggregate,
    format: FormatLike,
    options: unknown,
    now?: number,
  ) => Promise<PublicSubContentResult>;
  buildFullConfig: (input: BuildFullConfigInput) => Promise<FullConfigContentResult>;
  renderAggregateContent: (content: unknown, baseUrl: unknown) => string;
  tvboxBuilder: ReturnType<typeof createTvboxBuilder>;
}

/** 可选日志端口（Phase 4 批 3）：缺省保持既有 moduleLogger；仅函数参数注入，不经环境变量/设置控制。 */
export interface PublicContentLog {
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface PublicContentDeps {
  db: CacheDb;
  aggregates: PublicAggregates;
  resources?: unknown;
  tvboxBuilder: ReturnType<typeof createTvboxBuilder>;
  publicSubstore: {
    request: (
      pathname: string,
      options?: { headers?: Record<string, string>; timeout?: number },
    ) => Promise<unknown>;
  };
  log?: PublicContentLog;
  /** 完整配置外部模板出站 seam（测试注入；生产默认统一安全出站）。 */
  fullConfigFetch?: {
    fetchImpl?: Parameters<typeof buildFullConfigContent>[0]['fetchImpl'];
    resolveTarget?: (url: string) => Promise<URL>;
  };
}

export interface FetchSubOptions {
  ignoreFailedRemoteSub?: boolean;
  collectionName?: string;
}

interface CollectionSubscriptionSource {
  id?: unknown;
  name?: unknown;
  collection?: string;
  revision?: unknown;
  config?: PublicAggregateConfig | null;
}

interface CollectionDeps {
  aggregateSubscriptionNames: (aggregate: CollectionSubscriptionSource) => string[];
  isSubscriptionEnabled: (name: string) => boolean;
  ensureAggregateCollection: (...args: unknown[]) => Promise<unknown>;
  aggregateCollectionName: (id: unknown) => string;
  readAggregateRevision: (id: unknown) => unknown;
}

interface PublicContentContext {
  db: CacheDb;
  aggregates: PublicAggregates;
  resources: unknown;
  tvboxBuilder: ReturnType<typeof createTvboxBuilder>;
  publicSubstore: PublicContentDeps['publicSubstore'];
  findResourceById: (id: unknown) => PublicResource | null;
  links: ReturnType<typeof createResourceAggregateLinks>;
  nodeStats: PublicAggregates['nodeStats'];
  log: PublicContentLog;
  fullConfigFetch?: PublicContentDeps['fullConfigFetch'];
}

function buildRules(ctx: PublicContentContext, aggregate: PublicAggregate) {
  const result = buildRulesAggregateContentWithDeps(
    {
      name: aggregate.name,
      ruleIds: aggregate.ruleIds,
      updatedAt: aggregate.updatedAt,
      // 规则核心以 `aggregate.config || {}` 读取：null 与 undefined 等价。
      config: aggregate.config ?? undefined,
    },
    {
      findResourceById: ctx.findResourceById,
      BEHAVIORS,
      FORMATS,
    },
  );
  return {
    body: result.content,
    contentType: result.contentType,
    stats: result.stats,
    lastModified: result.lastModified || '',
  };
}

function buildRuleFormat(
  ctx: PublicContentContext,
  aggregate: PublicAggregate,
  format: unknown,
  strategyValue: unknown,
) {
  const collected = ctx.links.collectRuleFormatSourcesForAggregate(aggregate);
  const result = convertRuleSources(collected.sources, {
    format,
    strategy: normalizeStrategy(strategyValue),
  });
  return {
    body: result.body,
    contentType: result.contentType,
    stats: result.stats,
    lastModified: collected.lastModified || '',
  };
}

function buildBookSource(ctx: PublicContentContext, aggregate: PublicAggregate) {
  const config = aggregate.config || {};
  const all = ctx.aggregates.listPublicResourcesByKind('legado_book_source');
  const resources = config.mode === 'all' ? all : orderBookSourceResources(all, config.resourceIds);
  const result = mergeBookSources(resources, {
    label: `书源订阅「${aggregate.name || '未命名'}」`,
  });
  let body = result.content;
  let bookSources = result.stats.bookSources;
  if (config.healthFilter === 'reachable') {
    const merged = JSON.parse(result.content) as unknown;
    const filtered = filterBookSourcesByHealth(merged, healthMap(ctx.db, Date.now()));
    if (!filtered.items.length) {
      throw new HttpError(502, 'Book Source Aggregate Unavailable', {
        code: 'aggregate_unavailable',
      });
    }
    body = stringifyBookSources(filtered.items);
    bookSources = filtered.items.length;
  }
  return {
    body,
    contentType: result.contentType,
    stats: { ...result.stats, bookSources },
    lastModified: latestUpdatedAt(resources),
    skipped: result.skipped || [],
  };
}

function buildFile(ctx: PublicContentContext, aggregate: PublicAggregate) {
  const built = buildFileAggregateContentWithDeps(aggregate, {
    findResourceById: ctx.findResourceById,
  });
  return {
    body: built.content,
    contentType: built.contentType,
    stats: built.stats,
    partial: built.partial,
    lastModified: built.lastModified || '',
  };
}

function buildProfile(
  ctx: PublicContentContext,
  aggregate: PublicAggregate,
  baseUrl: unknown,
  request?: PublicProfileRequest | null,
) {
  try {
    const result = request
      ? request.buildProfile(aggregate, { baseUrl, maskTokens: false })
      : ctx.aggregates.buildPublicProfileContent(aggregate, {
          baseUrl,
          maskTokens: false,
          createLinks: false,
        });
    return { body: result.content, contentType: 'text/yaml; charset=utf-8' };
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      throw new HttpError(409, 'No Usable Members', { code: 'no_usable_members' });
    }
    throw err;
  }
}

function collectionDeps(ctx: PublicContentContext): CollectionDeps {
  return {
    aggregateSubscriptionNames: (value) => normalizeSubscriptionNames(value?.config?.subscriptions),
    isSubscriptionEnabled: ctx.aggregates.isSubscriptionEnabled,
    ensureAggregateCollection: (...args) =>
      ctx.aggregates.publicGateway.ensureAggregateCollection(...args),
    aggregateCollectionName: (id) => ctx.aggregates.publicGateway.aggregateCollectionName(id),
    readAggregateRevision: (id) => ctx.aggregates.findInternalById(id)?.revision,
  };
}

async function fetchSubBody(
  ctx: PublicContentContext,
  aggregate: PublicAggregate,
  format: FormatLike,
  options: FormatOptions,
  { ignoreFailedRemoteSub = false, collectionName: preset }: FetchSubOptions = {},
) {
  const collectionName =
    preset || (await resolveAggregateCollectionWithDeps(aggregate, collectionDeps(ctx)));
  const params = new URLSearchParams();
  if (format.target) params.set('target', String(format.target));
  // 仅在严格生成失败后重试：一个远端子订阅失效时忽略它，发布其余成员。
  if (ignoreFailedRemoteSub) params.set('ignoreFailedRemoteSub', 'true');
  if (options.includeUnsupportedProxy) params.set('includeUnsupportedProxy', 'true');
  if (options.prettyYaml) params.set('prettyYaml', 'true');
  if (options.noFlow) params.set('noFlow', 'true');
  const query = params.toString();
  const content = await ctx.publicSubstore.request(
    `/download/collection/${encodeURIComponent(collectionName)}${query ? `?${query}` : ''}`,
    { headers: { Accept: '*/*' }, timeout: 30_000 },
  );
  if (!content || !String(content).trim()) {
    throw new HttpError(502, `订阅引擎格式「${format.label}」没有返回内容`, {
      code: 'upstream_error',
    });
  }
  if (looksLikeInvalidContent(content)) {
    throw new HttpError(502, `订阅引擎格式「${format.label}」返回内容异常`, {
      code: 'upstream_error',
    });
  }
  return { body: String(content), contentType: format.contentType, passthrough: true };
}

function staleResult(row: ContentCacheRow, format: FormatLike, now: number = Date.now()) {
  return {
    body: row.content,
    contentType: format.contentType,
    passthrough: true,
    cache: 'stale',
    cacheAgeSeconds: Math.max(0, Math.floor((now - Date.parse(row.cached_at || '')) / 1000)),
  };
}

/**
 * 只有在真正调用订阅引擎并成功生成新鲜内容后才统计；异步、全路径兜底。
 * 统计失败不影响公开响应、缓存与响应头。
 */
function scheduleNodeStats(
  ctx: PublicContentContext,
  aggregate: PublicAggregate,
  format: FormatLike,
  body: unknown,
  partial: boolean,
) {
  try {
    ctx.nodeStats?.schedule?.({ aggregate, formatId: format.id, body, partial });
  } catch {
    /* 统计调度不改变公开响应 */
  }
}

/** 内容未变化时只续期 cached_at，避免每个公开请求全量重写 content。 */
function persistSubContent(
  ctx: PublicContentContext,
  cache: AggregateContentCacheInspection,
  format: FormatLike,
  body: unknown,
  cachedAt: unknown,
) {
  if (cache.matched && String(cache.row.content ?? '') === String(body)) {
    touchAggregateContentCache(ctx.db, {
      aggregateId: cache.aggregateId,
      formatId: format.id,
      cachedAt,
      signature: cache.signature,
      expectedCachedAt: cache.row.cached_at,
      expectedLastFailedAt: cache.row.last_failed_at ?? null,
    });
    return;
  }
  saveAggregateContentCache(ctx.db, {
    aggregateId: cache.aggregateId,
    formatId: format.id,
    signature: cache.signature,
    content: body,
    cachedAt,
  });
}

/**
 * 严格生成失败且无快照时，再尝试忽略失效的远端子订阅。
 * 只在引擎内容错误（502）时重试；超时/未启动/鉴权等错误不重试。
 * 有快照时优先保留上次完整内容，不用部分成员结果覆盖。
 */
async function fetchPartialSub(
  ctx: PublicContentContext,
  aggregate: PublicAggregate,
  format: FormatLike,
  options: FormatOptions,
  err: unknown,
  collectionName?: string,
) {
  if (!(err instanceof HttpError) || err.status !== 502) return null;
  try {
    return await fetchSubBody(ctx, aggregate, format, options, {
      ignoreFailedRemoteSub: true,
      ...(collectionName ? { collectionName } : {}),
    });
  } catch {
    return null;
  }
}

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
async function buildSub(ctx: PublicContentContext, aggregate: PublicAggregate, format: FormatLike, options: FormatOptions, now: number = Date.now()) {
  const cache = inspectAggregateContentCache(
    ctx.db,
    aggregate,
    format,
    options,
    ctx.aggregates.isSubscriptionEnabled,
    now,
  );
  if (cache.membership.allDisabled) {
    throw new HttpError(503, 'All Subscriptions Disabled', {
      code: ALL_MEMBERS_DISABLED_CODE,
    });
  }
  if (!cache.membership.enabled.length && !cache.membership.hasCollection) {
    throw new HttpError(502, 'Format Unavailable', { code: 'format_unavailable' });
  }
  // 成功内容短 TTL：客户端突发拉取直接返回快照，不再每个请求都打订阅引擎。
  if (cache.fresh) return { ...staleResult(cache.row, format, now), cache: 'fresh' };
  if (cache.cooldownActive) return staleResult(cache.row, format, now);
  let collectionName: string | undefined;
  try {
    collectionName = await resolveAggregateCollectionWithDeps(aggregate, collectionDeps(ctx));
    const result = await fetchSubBody(ctx, aggregate, format, options, { collectionName });
    persistSubContent(ctx, cache, format, result.body, new Date(now).toISOString());
    scheduleNodeStats(ctx, aggregate, format, result.body, false);
    return { ...result, cache: 'fresh' };
  } catch (err) {
    if (!cache.matched) {
      const partial = await fetchPartialSub(ctx, aggregate, format, options, err, collectionName);
      if (partial) {
        persistSubContent(ctx, cache, format, partial.body, new Date(now).toISOString());
        scheduleNodeStats(ctx, aggregate, format, partial.body, true);
        ctx.log.warn('聚合订阅严格生成失败，已忽略失效成员生成', {
          slug: String(aggregate.slug || ''),
          status: Number(errorLike(err)?.status) || 0,
        });
        return { ...partial, cache: 'fresh' };
      }
      throw err;
    }
    // 失败日志带 slug 与状态码，不含上游 URL/凭据/正文。
    ctx.log.warn('聚合订阅生成失败，已回退快照', {
      slug: String(aggregate.slug || ''),
      status: Number(errorLike(err)?.status) || 0,
    });
    markAggregateContentCacheFailure(ctx.db, {
      aggregateId: cache.aggregateId,
      formatId: format.id,
      signature: cache.signature,
      failedAt: new Date(now).toISOString(),
      error: errorLike(err),
    });
    return staleResult(cache.row, format, now);
  }
}

function latestUpdatedAt(list: PublicResource[]) {
  let latest = '';
  for (const item of list) {
    if (item?.updatedAt && item.updatedAt > latest) latest = item.updatedAt;
  }
  return latest;
}

/** 完整配置取引擎原样节点输出：不走纯节点缓存，也不做失效成员容错重试。 */
async function fetchFullConfigEngine(
  ctx: PublicContentContext,
  aggregate: PublicAggregate,
  format: FormatLike,
  options: FormatOptions,
): Promise<string> {
  const collectionName = await resolveAggregateCollectionWithDeps(aggregate, collectionDeps(ctx));
  const result = await fetchSubBody(ctx, aggregate, format, options, { collectionName });
  return String(result.body);
}

async function buildFullConfig(ctx: PublicContentContext, input: BuildFullConfigInput) {
  return buildFullConfigContent(
    {
      db: ctx.db,
      aggregates: ctx.aggregates,
      buildFile: (aggregate) => {
        const built = buildFile(ctx, aggregate);
        return {
          content: String(built.body ?? ''),
          lastModified: String(built.lastModified ?? ''),
        };
      },
      fetchEngine: (aggregate, format, options) =>
        fetchFullConfigEngine(ctx, aggregate, format, options),
      fetchImpl: ctx.fullConfigFetch?.fetchImpl,
      resolveTarget: ctx.fullConfigFetch?.resolveTarget,
      log: ctx.log,
    },
    input,
  );
}

function looksLikeInvalidContent(content: unknown) {
  const text = String(content || '');
  const trimmed = text.trimStart();
  if (/^<(?:!doctype|html|head|body)\b/i.test(trimmed)) return true;
  if (text.length > 2 * 1024 * 1024 || !trimmed.startsWith('{')) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Boolean(
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed.status === 'failed' || parsed.error),
    );
  } catch {
    return false;
  }
}

export function createPublicContent({
  db,
  aggregates,
  resources,
  tvboxBuilder,
  publicSubstore,
  log,
  fullConfigFetch,
}: PublicContentDeps) {
  const findResourceById = (id: unknown) => aggregates.findPublicResource(id);
  const links = createResourceAggregateLinks({
    HttpError,
    findResourceById,
    findResourceBySlug: () => null,
    findAggregateBySlug: (slug) => aggregates.findInternalBySlug(slug),
    normalizeRuleType,
    ruleTypeProxy: RULE_TYPE_PROXY,
    behaviors: BEHAVIORS,
  });
  const ctx: PublicContentContext = {
    db,
    aggregates,
    resources,
    tvboxBuilder,
    publicSubstore,
    findResourceById,
    links,
    nodeStats: aggregates.nodeStats,
    log: log ?? moduleLogger('aggregate-public'),
    fullConfigFetch,
  };
  return {
    buildRules: (aggregate: PublicAggregate) => buildRules(ctx, aggregate),
    buildRuleFormat: (aggregate: PublicAggregate, format: unknown, strategy: unknown) =>
      buildRuleFormat(ctx, aggregate, format, strategy),
    buildBookSource: (aggregate: PublicAggregate) => buildBookSource(ctx, aggregate),
    buildFile: (aggregate: PublicAggregate) => buildFile(ctx, aggregate),
    buildProfile: (
      aggregate: PublicAggregate,
      baseUrl: unknown,
      request?: PublicProfileRequest | null,
    ) => buildProfile(ctx, aggregate, baseUrl, request),
    buildSub: (
      aggregate: PublicAggregate,
      format: FormatLike,
      options: FormatOptions,
      now?: number,
    ) => buildSub(ctx, aggregate, format, options, now),
    buildFullConfig: (input: BuildFullConfigInput) => buildFullConfig(ctx, input),
    renderAggregateContent,
    tvboxBuilder,
  };
}
