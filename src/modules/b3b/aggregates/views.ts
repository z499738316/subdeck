/*
 * B3b aggregates 视图与统计：显式白名单，不输出 accessToken/cached*；
 * hasAccessToken 只放顶层，stats 不再包含该字段。
 */
import { normalizeAiAuthMode, normalizeAiModelType } from '../../../shared/ai/protocol/index.js';
import { sanitizeTtsTypeConfigForRead } from '../resources/ai-config/tts-config.js';
import { parseAiModelsColumn } from '../../../shared/ai/models.js';
import { mapRowToAggregate } from './stats/rows.js';
import { aggregateStats } from './stats/stats.js';
import { legacyAggregatePath, getFormats } from './links.js';
import { paginationOf } from '../service.js';
import { orderBookSourceResources } from '../../legado/core/index.js';
import { aggregateSubscriptionNames, collectRowNeeds, matchesListQuery } from './repository.js';
import { subscriptionMemberName } from '../subscription-id.js';
import type {
  AggregateRow,
  AggregateSearchRow,
  ListPageNeeds,
  ListPageQuery,
  ListRowFilter,
} from './repository.js';
export { aggregateSubscriptionNames };
import type {
  AggregateKeyCount,
  ContentCacheRow,
  NodeStatsSummary,
  ResourceRow,
  TvboxCacheInfo,
} from './repository-data.js';

export interface InternalAggregate {
  id?: number;
  slug: string;
  name: string;
  kind: string;
  collection?: string;
  config: Record<string, unknown>;
  ruleIds: unknown[];
  rulePolicies?: Record<string, unknown> | null;
  options?: Record<string, unknown> | null;
  enabled?: unknown;
  hidden?: unknown;
  expiresAt?: string | null;
  revision?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
  accessToken: string;
  accessKeysMigrated?: unknown;
  [key: string]: unknown;
}

export interface ResourceView {
  id: number;
  slug?: string;
  name?: string;
  kind?: string;
  ruleType?: unknown;
  behavior?: string;
  format?: string;
  content?: string;
  sourceUrl?: string;
  enabled?: boolean;
  revision?: number;
  updatedAt?: string;
  tvbox?: { epgTemplate: string; logoTemplate: string } | null;
  ai?: {
    protocol?: unknown;
    baseUrl?: unknown;
    model?: unknown;
    models?: unknown;
    modelType?: unknown;
    endpoints?: unknown[];
    typeConfig?: unknown;
    limits?: unknown;
    auth?: unknown;
    hasKey?: boolean;
  } | null;
}

export interface AggregateViewsRepository {
  countEnabledUpstreamKeys(resourceId: unknown): number;
  findResourceRow(id: unknown): ResourceRow | null;
  findResourceRowsByIds(ids: unknown): Map<number, ResourceRow>;
  findAggregateRowsByIds(ids: unknown): Map<number, AggregateRow>;
  listResourceRowsByKind(kind: unknown): ResourceRow[];
  findRowById(id: unknown): AggregateRow | null;
  countListRows(filter: ListRowFilter): number;
  listPageRows(filter: ListRowFilter, limit: number, offset: number): AggregateRow[];
  listSearchCandidates(filter: ListRowFilter): AggregateSearchRow[];
  countListKinds(): Record<string, number>;
  countListEnabled(): number;
  listExpiryRows(): Array<{ enabled: number; expires_at: string }>;
  isSubscriptionEnabled(name: unknown): boolean;
  listSubscriptionStates(): Map<string, boolean>;
  listSubscriptionContentCache(aggregateId: unknown): ContentCacheRow[];
  countAggregateKeys(aggregateId: unknown): AggregateKeyCount;
  listAggregateKeyCounts(ids: unknown): Map<number, AggregateKeyCount>;
  countProtectedAggregates(): number;
  listEnabledUpstreamKeyCounts(ids: unknown): Map<number, number>;
  getTvboxCacheInfo(aggregateId: unknown): TvboxCacheInfo;
  listTvboxCacheInfo(ids: unknown): Map<number, TvboxCacheInfo>;
  listLatestNodeStats(ids: unknown): Map<number, NodeStatsSummary>;
}

export interface AggregateReadOverrides {
  findResourceById?(id: unknown): ResourceView | null;
  isSubscriptionEnabled?(name: unknown): boolean;
  readAggregateRow?(id: unknown): InternalAggregate | null;
  findAggregateById?(id: unknown): InternalAggregate | null;
}

export interface AggregateEnrichContext {
  isSubscriptionEnabled?(name: unknown): boolean;
  findResourceById?(id: unknown): ResourceView | null;
  findAggregateById?(id: unknown): InternalAggregate | null;
  bookSourceResources?: ResourceView[];
  keyCounts?: Map<number, AggregateKeyCount>;
  tvboxCache?: Map<number, TvboxCacheInfo>;
  nodeStatsLatest?: Map<number, NodeStatsSummary>;
}

interface AggregateViewsDeps {
  AGGREGATE_KINDS: readonly string[];
  DEFAULT_AGGREGATE_OPTIONS: Record<string, unknown>;
  normalizeAiStrategy(value: unknown): unknown;
  normalizeAiModelWeights(modelIds: unknown[], rawWeights: unknown): Record<string, number>;
  normalizeProfileConfig(
    raw: unknown,
    options?: unknown,
    deps?: unknown,
  ): { config: Record<string, unknown> };
  BEHAVIORS: unknown[];
  FORMATS: unknown[];
  qualityView?(aggregate: InternalAggregate, options: { detail: boolean }): unknown;
}

interface AggregateViewsContext {
  repository: AggregateViewsRepository;
  deps: AggregateViewsDeps;
}

interface AggregateView {
  id: number;
  slug: string;
  name: string;
  kind: string;
  collection: string;
  config: Record<string, unknown>;
  ruleIds: unknown[];
  rulePolicies: Record<string, unknown>;
  options: Record<string, unknown>;
  enabled: boolean;
  hidden: boolean;
  expiresAt: unknown;
  revision: number;
  createdAt: unknown;
  updatedAt: unknown;
  subscriptions: string[];
  publicPath: string;
  hasAccessToken: boolean;
  keyCount: number;
  enabledKeyCount: number;
  stats: unknown;
  ruleCount: number;
  quality?: unknown;
  cache?: unknown;
  contentCache?: unknown;
}

function parseJson(value: string | null | undefined, fallback: unknown) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonArray(value: string | null | undefined): unknown[] {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
}

function mapResourceForAggregate(row: ResourceRow | null, hasKey: boolean): ResourceView | null {
  if (!row) return null;
  const kind = row.kind === 'mihomo_rules' ? 'rules' : row.kind;
  const models = row.kind === 'ai_model' ? parseAiModelsColumn(row.ai_models) || [] : [];
  const modelType = row.kind === 'ai_model' ? normalizeAiModelType(row.ai_model_type) : '';
  const isTts = modelType === 'tts' || models.some((entry) => (entry.type || modelType) === 'tts');
  const rawTypeConfig = parseJson(row.ai_type_config, {}) as Record<string, unknown>;
  const ai =
    row.kind === 'ai_model'
      ? {
          protocol: row.ai_protocol || 'anthropic',
          baseUrl: row.ai_base_url || '',
          model: row.ai_model || '',
          models,
          modelType,
          endpoints: parseJsonArray(row.ai_endpoints),
          typeConfig: isTts ? sanitizeTtsTypeConfigForRead(rawTypeConfig) : rawTypeConfig,
          limits: parseJson(row.ai_limits, {}),
          auth: normalizeAiAuthMode(row.ai_auth),
          hasKey: Boolean(hasKey),
        }
      : null;
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind,
    ruleType: kind === 'rules' ? row.rule_type || 'proxy' : '',
    behavior: row.behavior,
    format: row.format,
    content: row.content || '',
    sourceUrl: row.source_url || '',
    enabled: Boolean(row.enabled),
    revision: Number(row.revision) || 1,
    updatedAt: row.updated_at || '',
    // TVBox 模板：公开索引的 epg/logo 输出依赖这两个字段（旧 rowToResource 同口径）。
    tvbox:
      kind === 'tvbox_json'
        ? {
            epgTemplate: row.tvbox_epg_template || '',
            logoTemplate: row.tvbox_logo_template || '',
          }
        : null,
    ai,
  };
}

function rowToResource(
  ctx: AggregateViewsContext,
  row: ResourceRow | null,
  upstreamKeyCounts?: Map<number, number>,
): ResourceView | null {
  if (!row) return null;
  const hasKey =
    row.kind === 'ai_model'
      ? upstreamKeyCounts
        ? (upstreamKeyCounts.get(Number(row.id)) || 0) > 0
        : ctx.repository.countEnabledUpstreamKeys(row.id) > 0
      : false;
  return mapResourceForAggregate(row, hasKey);
}

function findResourceById(ctx: AggregateViewsContext, id: unknown): ResourceView | null {
  return rowToResource(ctx, ctx.repository.findResourceRow(id));
}

function filterBookSourceResources(
  aggregate: InternalAggregate,
  all: ResourceView[],
): ResourceView[] {
  const config: Record<string, unknown> = aggregate.config || {};
  if (config.mode === 'all') return all;
  return orderBookSourceResources(all, config.resourceIds);
}

function listBookSourceAggregateResources(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate,
): ResourceView[] {
  const all = ctx.repository
    .listResourceRowsByKind('legado_book_source')
    .map((row) => rowToResource(ctx, row))
    .filter((resource): resource is ResourceView => resource !== null);
  return filterBookSourceResources(aggregate, all);
}

function rowToAggregate(
  ctx: AggregateViewsContext,
  row: AggregateRow | null,
  overrides?: AggregateReadOverrides,
): InternalAggregate | null {
  const findRes = overrides?.findResourceById ?? ((id: unknown) => findResourceById(ctx, id));
  const isSub = overrides?.isSubscriptionEnabled ?? ctx.repository.isSubscriptionEnabled;
  const readAgg =
    overrides?.readAggregateRow ??
    overrides?.findAggregateById ??
    ((id: unknown) => findAggregateById(ctx, id));
  return mapRowToAggregate(row, {
    AGGREGATE_KINDS: ctx.deps.AGGREGATE_KINDS,
    DEFAULT_AGGREGATE_OPTIONS: ctx.deps.DEFAULT_AGGREGATE_OPTIONS,
    normalizeAiStrategy: ctx.deps.normalizeAiStrategy,
    normalizeAiModelWeights: ctx.deps.normalizeAiModelWeights,
    findResourceById: findRes,
    normalizeProfileConfig: (raw: unknown, options: unknown) =>
      ctx.deps.normalizeProfileConfig(raw, options, {
        findResourceById: findRes,
        isSubscriptionEnabled: isSub,
        readAggregateRow: readAgg,
      }),
    BEHAVIORS: ctx.deps.BEHAVIORS,
    FORMATS: ctx.deps.FORMATS,
  });
}

function findAggregateById(ctx: AggregateViewsContext, id: unknown): InternalAggregate | null {
  return rowToAggregate(ctx, ctx.repository.findRowById(id));
}

function contentCacheInfo(ctx: AggregateViewsContext, aggregateId: unknown) {
  return ctx.repository.listSubscriptionContentCache(aggregateId).map((row) => ({
    formatId: String(row.format_id),
    bytes: Number(row.bytes) || 0,
    cachedAt: row.cached_at,
    lastFailedAt: row.last_failed_at || null,
    lastError: row.last_error || '',
  }));
}

function statsFor(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate,
  enrich?: AggregateEnrichContext,
): Record<string, unknown> {
  const findRes = enrich?.findResourceById ?? ((id: unknown) => findResourceById(ctx, id));
  const findAgg = enrich?.findAggregateById ?? ((id: unknown) => findAggregateById(ctx, id));
  const stats: Record<string, unknown> = aggregateStats(aggregate, {
    findAggregateById: findAgg,
    aggregateSubscriptionNames,
    listBookSourceAggregateResources: (item: InternalAggregate) =>
      enrich?.bookSourceResources
        ? filterBookSourceResources(item, enrich.bookSourceResources)
        : listBookSourceAggregateResources(ctx, item),
    normalizeAiStrategy: ctx.deps.normalizeAiStrategy,
    findResourceById: findRes,
    isSubscriptionEnabled: enrich?.isSubscriptionEnabled ?? ctx.repository.isSubscriptionEnabled,
  });
  delete stats.hasAccessToken;
  return stats;
}

function keyCountsFor(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate,
  enrich?: AggregateEnrichContext,
) {
  if (enrich?.keyCounts) return enrich.keyCounts.get(Number(aggregate.id)) || {};
  return ctx.repository.countAggregateKeys(aggregate.id);
}

function qualityFor(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate,
  detail: boolean,
  enrich?: AggregateEnrichContext,
) {
  if (enrich?.nodeStatsLatest && !detail) {
    return { latest: enrich.nodeStatsLatest.get(Number(aggregate.id)) || null };
  }
  return ctx.deps.qualityView?.(aggregate, { detail }) || { latest: null };
}

function cacheInfoFor(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate,
  enrich?: AggregateEnrichContext,
): TvboxCacheInfo {
  if (enrich?.tvboxCache) {
    return enrich.tvboxCache.get(Number(aggregate.id)) || { cachedAt: '', bytes: 0, lastError: '' };
  }
  return ctx.repository.getTvboxCacheInfo(aggregate.id);
}

function serializeView(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate | null,
  { detail = false, enrich }: { detail?: boolean; enrich?: AggregateEnrichContext } = {},
): AggregateView | null {
  if (!aggregate) return null;
  const stats = statsFor(ctx, aggregate, enrich);
  const keyCounts = keyCountsFor(ctx, aggregate, enrich);
  const view: AggregateView = {
    id: Number(aggregate.id),
    slug: aggregate.slug,
    name: aggregate.name,
    kind: aggregate.kind,
    collection: aggregate.collection || '',
    config: aggregate.config || {},
    ruleIds: Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds : [],
    rulePolicies: aggregate.rulePolicies || {},
    options: aggregate.options || {},
    enabled: Boolean(aggregate.enabled),
    hidden: Boolean(aggregate.hidden),
    expiresAt: aggregate.expiresAt ?? null,
    revision: Number(aggregate.revision) || 1,
    createdAt: aggregate.createdAt,
    updatedAt: aggregate.updatedAt,
    subscriptions: aggregateSubscriptionNames(aggregate),
    publicPath: legacyAggregatePath(aggregate),
    hasAccessToken: Number(keyCounts?.enabled) > 0,
    keyCount: Number(keyCounts?.total) || 0,
    enabledKeyCount: Number(keyCounts?.enabled) || 0,
    stats,
    ruleCount: Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds.length : 0,
  };
  if (aggregate.kind === 'substore') {
    view.quality = qualityFor(ctx, aggregate, detail, enrich);
  }
  if (aggregate.kind === 'tvbox') view.cache = cacheInfoFor(ctx, aggregate, enrich);
  if (detail && aggregate.kind === 'substore') {
    view.contentCache = contentCacheInfo(ctx, aggregate.id);
  }
  return view;
}

function buildResourceEnrich(
  ctx: AggregateViewsContext,
  needs: ListPageNeeds,
  enrich: AggregateEnrichContext,
): { findResourceById(id: unknown): ResourceView | null } {
  const ids = [...needs.resourceIds];
  const rows = ids.length
    ? ctx.repository.findResourceRowsByIds(ids)
    : new Map<number, ResourceRow>();
  const counts = ids.length
    ? ctx.repository.listEnabledUpstreamKeyCounts(ids)
    : new Map<number, number>();
  const views = new Map<number, ResourceView | null>();
  for (const row of rows.values()) views.set(Number(row.id), rowToResource(ctx, row, counts));
  if (needs.needBookSources) {
    enrich.bookSourceResources = ctx.repository
      .listResourceRowsByKind('legado_book_source')
      .map((row) => rowToResource(ctx, row, counts))
      .filter((resource): resource is ResourceView => resource !== null);
  }
  return {
    findResourceById(id: unknown): ResourceView | null {
      const key = Number(id);
      if (views.has(key)) return views.get(key) ?? null;
      if (needs.resourceIds.has(key)) return null;
      const value = findResourceById(ctx, id);
      views.set(key, value);
      return value;
    },
  };
}

function readEnrichedAggregate(
  ctx: AggregateViewsContext,
  enrich: AggregateEnrichContext,
  cache: Map<number, InternalAggregate | null>,
  rows: Map<number, AggregateRow>,
  needs: ListPageNeeds,
  id: unknown,
): InternalAggregate | null {
  const key = Number(id);
  if (cache.has(key)) return cache.get(key) ?? null;
  let value: InternalAggregate | null;
  if (rows.has(key)) value = rowToAggregate(ctx, rows.get(key) || null, enrich);
  else if (needs.aggregateIds.has(key)) value = null;
  else value = findAggregateById(ctx, id);
  cache.set(key, value);
  return value;
}

function buildListEnrich(ctx: AggregateViewsContext, rows: AggregateRow[]): AggregateEnrichContext {
  const needs: ListPageNeeds = {
    resourceIds: new Set(),
    aggregateIds: new Set(),
    substoreIds: [],
    tvboxIds: [],
    needBookSources: false,
    needStates: false,
  };
  for (const row of rows) collectRowNeeds(ctx, row, needs);
  const enrich: AggregateEnrichContext = {};
  if (needs.needStates) {
    const states = ctx.repository.listSubscriptionStates();
    enrich.isSubscriptionEnabled = (name: unknown) => {
      const key = subscriptionMemberName(name);
      return states.has(key) ? states.get(key) === true : true;
    };
  }
  const resources = buildResourceEnrich(ctx, needs, enrich);
  enrich.findResourceById = resources.findResourceById;
  const aggRows = needs.aggregateIds.size
    ? ctx.repository.findAggregateRowsByIds([...needs.aggregateIds])
    : new Map<number, AggregateRow>();
  const aggCache = new Map<number, InternalAggregate | null>();
  enrich.findAggregateById = (id: unknown) =>
    readEnrichedAggregate(ctx, enrich, aggCache, aggRows, needs, id);
  if (needs.substoreIds.length) {
    enrich.nodeStatsLatest = ctx.repository.listLatestNodeStats(needs.substoreIds);
  }
  if (needs.tvboxIds.length) enrich.tvboxCache = ctx.repository.listTvboxCacheInfo(needs.tvboxIds);
  enrich.keyCounts = ctx.repository.listAggregateKeyCounts(rows.map((row) => Number(row.id)));
  return enrich;
}

/*
 * 列表统计：全量口径、任何筛选不变；分类/启用数下推 SQL，到期判定仍按
 * JS 墙钟逐行解析（不可解析不算到期，不得用 SQL 日期函数计数）。
 */
function listStats(ctx: AggregateViewsContext) {
  const kinds: Record<string, number> = {
    substore: 0,
    rules: 0,
    tvbox: 0,
    ai: 0,
    book_source: 0,
    profile: 0,
    file: 0,
  };
  for (const [kind, count] of Object.entries(ctx.repository.countListKinds())) {
    const key = kind in kinds ? kind : 'substore'; // 未知类型归订阅聚合（与 effectiveKind 同口径）
    kinds[key] += count;
  }
  const enabledRaw = ctx.repository.countListEnabled();
  const now = Date.now();
  let expired = 0;
  let expiredEnabled = 0;
  for (const row of ctx.repository.listExpiryRows()) {
    const at = Date.parse(String(row.expires_at));
    if (!Number.isFinite(at) || at > now) continue; // 与现状逐行判定同口径：不可解析不算到期
    expired += 1;
    if (row.enabled) expiredEnabled += 1;
  }
  const total = ctx.repository.countListRows({ kind: '' }); // 空 kind = 不加类型筛选
  const protectedCount = total > 0 ? ctx.repository.countProtectedAggregates() : 0;
  return { total, enabled: enabledRaw - expiredEnabled, protected: protectedCount, expired, kinds };
}

/*
 * 列表页（01 裁决二：SQL 定集合、JS 定搜索）：过滤/计数/分页下推 SQL；
 * 搜索词判定留在 JS（非 ASCII 大小写折叠不回退），搜索分支在页内之前
 * 只取窄列候选，不读取任何整行。
 */
function listPage(ctx: AggregateViewsContext, query: ListPageQuery) {
  const filter: ListRowFilter = { kind: query.kind, enabled: query.enabled };
  const offset = (query.page - 1) * query.pageSize;
  const needle = query.q.toLowerCase();
  let total: number;
  let pageRows: AggregateRow[];
  if (needle) {
    const hits = ctx.repository
      .listSearchCandidates(filter)
      .filter((row) => matchesListQuery(ctx, row, query));
    total = hits.length;
    const pageIds = hits.slice(offset, offset + query.pageSize).map((row) => Number(row.id));
    const rowsById = pageIds.length
      ? ctx.repository.findAggregateRowsByIds(pageIds)
      : new Map<number, AggregateRow>();
    pageRows = pageIds
      .map((id) => rowsById.get(id))
      .filter((row): row is AggregateRow => Boolean(row));
  } else {
    total = ctx.repository.countListRows(filter);
    pageRows = ctx.repository.listPageRows(filter, query.pageSize, offset);
  }
  const enrich = pageRows.length ? buildListEnrich(ctx, pageRows) : undefined;
  const items = pageRows
    .map((row) => serializeView(ctx, rowToAggregate(ctx, row, enrich), { enrich }))
    .filter((view): view is AggregateView => view !== null);
  return {
    items,
    pagination: paginationOf({ page: query.page, pageSize: query.pageSize, total }),
    meta: { formats: getFormats(), stats: listStats(ctx) },
  };
}

export function createAggregateViews(
  repository: AggregateViewsRepository,
  deps: AggregateViewsDeps,
) {
  const ctx: AggregateViewsContext = { repository, deps };
  return {
    rowToAggregate: (...args: [row: AggregateRow | null, overrides?: AggregateReadOverrides]) =>
      rowToAggregate(ctx, ...args),
    aggregateSubscriptionNames,
    findAggregateById: (...args: [id: unknown]) => findAggregateById(ctx, ...args),
    findResourceById: (...args: [id: unknown]) => findResourceById(ctx, ...args),
    rowToResource: (...args: [row: ResourceRow | null, upstreamKeyCounts?: Map<number, number>]) =>
      rowToResource(ctx, ...args),
    serializeView: (
      ...args: [
        aggregate: InternalAggregate | null,
        options?: { detail?: boolean; enrich?: AggregateEnrichContext },
      ]
    ) => serializeView(ctx, ...args),
    listPage: (...args: [query: ListPageQuery]) => listPage(ctx, ...args),
    getFormats,
    contentCacheInfo: (...args: [aggregateId: unknown]) => contentCacheInfo(ctx, ...args),
  };
}
