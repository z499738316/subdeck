/*
 * B3b aggregates 视图与统计：显式白名单，不输出 accessToken/cached*；
 * hasAccessToken 只放顶层，stats 不再包含该字段。
 */
import { normalizeAiAuthMode, normalizeAiModelType } from '../../../shared/ai/protocol/index.js';
import { parseAiModelsColumn } from '../../../shared/ai/models.js';
import { mapRowToAggregate } from './stats/rows.js';
import { aggregateStats } from './stats/stats.js';
import { legacyAggregatePath, getFormats } from './links.js';
import type { AggregateRow } from './repository.js';
import type { AggregateKeyCount, ContentCacheRow, ResourceRow } from './repository-data.js';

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
    capabilities?: unknown[];
    typeConfig?: unknown;
    limits?: unknown;
    auth?: unknown;
    hasKey?: boolean;
  } | null;
}

export interface AggregateViewsRepository {
  countEnabledUpstreamKeys(resourceId: unknown): number;
  findResourceRow(id: unknown): ResourceRow | null;
  listResourceRowsByKind(kind: unknown): ResourceRow[];
  findRowById(id: unknown): AggregateRow | null;
  isSubscriptionEnabled(name: unknown): boolean;
  listSubscriptionContentCache(aggregateId: unknown): ContentCacheRow[];
  countAggregateKeys(aggregateId: unknown): AggregateKeyCount;
  getTvboxCacheInfo(aggregateId: unknown): { cachedAt: string; bytes: number; lastError: string };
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

export function aggregateSubscriptionNames(
  aggregate: { config?: Record<string, unknown> | null } | null | undefined,
): string[] {
  const raw = aggregate?.config?.subscriptions;
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    const name =
      item && typeof item === 'object' ? String(item.name ?? '').trim() : String(item ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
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
  const ai =
    row.kind === 'ai_model'
      ? {
          protocol: row.ai_protocol || 'anthropic',
          baseUrl: row.ai_base_url || '',
          model: row.ai_model || '',
          models: parseAiModelsColumn(row.ai_models) || [],
          modelType: normalizeAiModelType(row.ai_model_type),
          endpoints: parseJsonArray(row.ai_endpoints),
          capabilities: parseJsonArray(row.ai_capabilities),
          typeConfig: parseJson(row.ai_type_config, {}),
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

function rowToResource(ctx: AggregateViewsContext, row: ResourceRow | null): ResourceView | null {
  if (!row) return null;
  const hasKey =
    row.kind === 'ai_model' ? ctx.repository.countEnabledUpstreamKeys(row.id) > 0 : false;
  return mapResourceForAggregate(row, hasKey);
}

function findResourceById(ctx: AggregateViewsContext, id: unknown): ResourceView | null {
  return rowToResource(ctx, ctx.repository.findResourceRow(id));
}

function listBookSourceAggregateResources(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate,
): ResourceView[] {
  const config: Record<string, unknown> = aggregate.config || {};
  const all = ctx.repository
    .listResourceRowsByKind('legado_book_source')
    .map((row) => rowToResource(ctx, row))
    .filter((resource): resource is ResourceView => resource !== null);
  if (config.mode === 'all') return all;
  const ids = new Set(Array.isArray(config.resourceIds) ? config.resourceIds.map(Number) : []);
  return all.filter((resource) => ids.has(Number(resource.id)));
}

function rowToAggregate(
  ctx: AggregateViewsContext,
  row: AggregateRow | null,
): InternalAggregate | null {
  return mapRowToAggregate(row, {
    AGGREGATE_KINDS: ctx.deps.AGGREGATE_KINDS,
    DEFAULT_AGGREGATE_OPTIONS: ctx.deps.DEFAULT_AGGREGATE_OPTIONS,
    normalizeAiStrategy: ctx.deps.normalizeAiStrategy,
    normalizeAiModelWeights: ctx.deps.normalizeAiModelWeights,
    findResourceById: (id: unknown) => findResourceById(ctx, id),
    normalizeProfileConfig: (raw: unknown, options: unknown) =>
      ctx.deps.normalizeProfileConfig(raw, options, {
        findResourceById: (id: unknown) => findResourceById(ctx, id),
        isSubscriptionEnabled: ctx.repository.isSubscriptionEnabled,
        readAggregateRow: (id: unknown) => findAggregateById(ctx, id),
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

function serializeView(
  ctx: AggregateViewsContext,
  aggregate: InternalAggregate | null,
  { detail = false }: { detail?: boolean } = {},
): AggregateView | null {
  if (!aggregate) return null;
  const stats: Record<string, unknown> = aggregateStats(aggregate, {
    findAggregateById: (id: unknown) => findAggregateById(ctx, id),
    aggregateSubscriptionNames,
    listBookSourceAggregateResources: (item: InternalAggregate) =>
      listBookSourceAggregateResources(ctx, item),
    normalizeAiStrategy: ctx.deps.normalizeAiStrategy,
    findResourceById: (id: unknown) => findResourceById(ctx, id),
    isSubscriptionEnabled: ctx.repository.isSubscriptionEnabled,
  });
  delete stats.hasAccessToken;
  const keyCounts = ctx.repository.countAggregateKeys(aggregate.id);
  // 未迁移（如迁移失败/缺 key）时旧单密钥仍可用：视图按 1 枚启用密钥兼容卡片与复制判定。
  const legacyFallback = !aggregate.accessKeysMigrated && aggregate.accessToken ? 1 : 0;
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
    hasAccessToken: Boolean(aggregate.accessToken),
    keyCount: Math.max(Number(keyCounts?.total) || 0, legacyFallback),
    enabledKeyCount: Math.max(Number(keyCounts?.enabled) || 0, legacyFallback),
    stats,
    ruleCount: Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds.length : 0,
  };
  if (aggregate.kind === 'substore') {
    view.quality = ctx.deps.qualityView?.(aggregate, { detail }) || { latest: null };
  }
  if (aggregate.kind === 'tvbox') view.cache = ctx.repository.getTvboxCacheInfo(aggregate.id);
  if (detail && aggregate.kind === 'substore')
    view.contentCache = contentCacheInfo(ctx, aggregate.id);
  return view;
}

export function createAggregateViews(
  repository: AggregateViewsRepository,
  deps: AggregateViewsDeps,
) {
  const ctx: AggregateViewsContext = { repository, deps };
  return {
    rowToAggregate: (...args: [row: AggregateRow | null]) => rowToAggregate(ctx, ...args),
    aggregateSubscriptionNames,
    findAggregateById: (...args: [id: unknown]) => findAggregateById(ctx, ...args),
    findResourceById: (...args: [id: unknown]) => findResourceById(ctx, ...args),
    rowToResource: (...args: [row: ResourceRow | null]) => rowToResource(ctx, ...args),
    serializeView: (
      ...args: [aggregate: InternalAggregate | null, options?: { detail?: boolean }]
    ) => serializeView(ctx, ...args),
    getFormats,
    contentCacheInfo: (...args: [aggregateId: unknown]) => contentCacheInfo(ctx, ...args),
  };
}
