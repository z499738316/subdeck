/*
 * B3b resources 行级数据访问（注入 3.0 baseline 连接）。
 * 显式列白名单：不读取/写入 legacy 列（resources.ai_key / access_token）。
 * 所有写入使用参数绑定；单资源写入由调用方提供 revision 条件（CAS）。
 */
import {
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from '../../../shared/slug.js';
import { parseAiModelsColumn } from '../../../shared/ai/models.js';
import { normalizeAiModelType } from '../../../shared/ai/protocol/index.js';
import { HttpError } from '../../../infra/errors.js';
import { budgetPeriodRange } from '../../../shared/ai/budget-config.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

/** resources 49 列（显式白名单，SELECT/INSERT 顺序即契约）。 */
export interface ResourceRow extends SqlRow {
  id: number;
  slug: string;
  name: string;
  kind: string;
  behavior: string | null;
  format: string | null;
  interval: number | null;
  description: string | null;
  content: string | null;
  enabled: number | null;
  revision: number | null;
  created_at: string | null;
  updated_at: string | null;
  source_url: string | null;
  source_auto_update: number | null;
  source_interval: number | null;
  source_synced_at: string | null;
  source_checked_at: string | null;
  source_error: string | null;
  rule_type: string | null;
  ai_protocol: string | null;
  ai_endpoints: string | null;
  ai_base_url: string | null;
  ai_model: string | null;
  ai_models: string | null;
  ai_model_type: string | null;
  ai_capabilities: string | null;
  ai_type_config: string | null;
  ai_limits: string | null;
  ai_auth: string | null;
  ai_thinking_policy: string | null;
  ai_price_input: number | null;
  ai_price_output: number | null;
  ai_price_cache_write: number | null;
  ai_price_cache_read: number | null;
  ai_price_request: number | null;
  ai_multiplier: number | null;
  ai_pricing_configured: number | null;
  ai_billing_mode: string | null;
  ai_billing_expression: string | null;
  ai_billing_unit: string | null;
  ai_billing_unit_size: number | null;
  ai_billing_unit_price: number | null;
  ai_budget: string | null;
  tvbox_epg_template: string | null;
  tvbox_logo_template: string | null;
  merged_into: number | null;
}

export interface ResourceListQuery {
  kind?: string;
  q?: string;
  ruleType?: string;
  enabled?: string;
  limit?: number;
  offset?: number;
}

export interface ResourceListFiltersInput {
  kind?: unknown;
  ruleType?: unknown;
  enabled?: unknown;
  model?: unknown;
  q?: unknown;
  [key: string]: unknown;
}

const KINDS_SET = new Set<unknown>([
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
  'ai_model',
]);

export function assertKind(value: unknown) {
  if (!KINDS_SET.has(value)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.kind', message: '未知的资源类型' }],
    });
  }
}

function invalidListParam(field: string, message: string): never {
  throw new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: `query.${field}`, message }],
  });
}

const AI_MODEL_FILTER_SET = new Set([
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
]);

export function listFiltersOf(query: ResourceListFiltersInput) {
  const kind = String(query.kind || '').trim();
  if (kind) assertKind(kind);
  const ruleType = String(query.ruleType || '').trim();
  if (ruleType && !['proxy', 'replace', 'toc'].includes(ruleType)) {
    invalidListParam('ruleType', '未知的规则子类型');
  }
  const enabled = String(query.enabled || '').trim();
  if (enabled && !['all', 'on', 'off'].includes(enabled)) {
    invalidListParam('enabled', '只能是 all/on/off');
  }
  const model = String(query.model || '').trim();
  if (model && !AI_MODEL_FILTER_SET.has(model)) invalidListParam('model', '未知的模型类型');
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  return { kind, ruleType, enabled: enabled === 'all' ? '' : enabled, model, q };
}

export interface SlugScope {
  resourceId?: number | null;
  aggregateId?: number | null;
}

export interface AllocateSlugOptions {
  kind?: string;
  ruleType?: string;
  exists?: ((candidate: string) => boolean) | null;
}

export interface BudgetUsage {
  tokensIn: number;
  tokensOut: number;
  tokens: number;
  requests: number;
  billableRequests: number;
  cost: number;
  costUnknown: number;
  characters: number;
  audioSeconds: number;
  images: number;
  videoSeconds: number;
  estimatedRequests: number;
  softAlertAt: unknown;
  hardAlertAt: unknown;
  updatedAt: unknown;
  periodType?: unknown;
  periodKey?: string;
  resetAtMs?: number;
}

export interface TvboxLiveChannelRow extends SqlRow {
  id: number;
  resource_id: number;
  channel_name: string | null;
  group_name: string | null;
  tvg_id: string | null;
  created_at: string | null;
}

export interface AggregatePreviewRow extends SqlRow {
  id: number;
  slug: string;
  name: string;
  kind: string;
  rule_ids: string | null;
  config: string | null;
  enabled: number | null;
  updated_at: string | null;
}

export interface RuleRow extends SqlRow {
  id: number;
  name: string;
  slug: string;
  kind: string;
  rule_type: string | null;
  content: string | null;
  enabled: number | null;
  updated_at: string | null;
}

export const RESOURCE_COLUMNS = Object.freeze([
  'id',
  'slug',
  'name',
  'kind',
  'behavior',
  'format',
  'interval',
  'description',
  'content',
  'enabled',
  'revision',
  'created_at',
  'updated_at',
  'source_url',
  'source_auto_update',
  'source_interval',
  'source_synced_at',
  'source_checked_at',
  'source_error',
  'rule_type',
  'ai_protocol',
  'ai_endpoints',
  'ai_base_url',
  'ai_model',
  'ai_models',
  'ai_model_type',
  'ai_capabilities',
  'ai_type_config',
  'ai_limits',
  'ai_auth',
  'ai_thinking_policy',
  'ai_price_input',
  'ai_price_output',
  'ai_price_cache_write',
  'ai_price_cache_read',
  'ai_price_request',
  'ai_multiplier',
  'ai_pricing_configured',
  'ai_billing_mode',
  'ai_billing_expression',
  'ai_billing_unit',
  'ai_billing_unit_size',
  'ai_billing_unit_price',
  'ai_budget',
  'tvbox_epg_template',
  'tvbox_logo_template',
  'merged_into',
]);

const SELECT_LIST = RESOURCE_COLUMNS.join(', ');

function escapeLike(value: unknown) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** 资源列表 SQL 过滤（全部参数绑定；q 走 LIKE 转义，大小写不敏感）。 */
function resourceListWhere(query: ResourceListQuery = {}): {
  where: string;
  params: Array<string | number>;
} {
  const clauses = ['merged_into IS NULL'];
  const params: Array<string | number> = [];
  const kind = String(query.kind || '');
  if (kind) {
    clauses.push('kind = ?');
    params.push(kind);
  }
  const ruleType = String(query.ruleType || '');
  if (ruleType) {
    clauses.push("COALESCE(NULLIF(rule_type, ''), 'proxy') = ?");
    params.push(ruleType);
  }
  if (query.enabled === 'on') clauses.push('COALESCE(enabled, 0) = 1');
  else if (query.enabled === 'off') clauses.push('COALESCE(enabled, 0) = 0');
  const q = String(query.q || '').trim();
  if (q) {
    const like = `%${escapeLike(q.toLowerCase())}%`;
    clauses.push(
      "(LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(slug) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '\\' OR (kind = 'ai_model' AND (LOWER(COALESCE(ai_base_url, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(ai_model, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(ai_models, '')) LIKE ? ESCAPE '\\')))",
    );
    params.push(like, like, like, like, like, like);
  }
  return { where: clauses.join(' AND '), params };
}

export function findResourceRow(db: PlatformDatabase, id: unknown): ResourceRow | null {
  return (
    (db.prepare(`SELECT ${SELECT_LIST} FROM resources WHERE id = ?`).get(Number(id)) as
      ResourceRow | undefined) || null
  );
}

export function listResourceRows(
  db: PlatformDatabase,
  query: ResourceListQuery = {},
): ResourceRow[] {
  const { limit = 50, offset = 0 } = query;
  const { where, params } = resourceListWhere(query);
  return db
    .prepare(
      `SELECT ${SELECT_LIST} FROM resources WHERE ${where}
       ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, Number(limit), Number(offset)) as ResourceRow[];
}

export function listAllResourceRowsForFilter(
  db: PlatformDatabase,
  query: ResourceListQuery = {},
): ResourceRow[] {
  const { where, params } = resourceListWhere(query);
  return db
    .prepare(
      `SELECT ${SELECT_LIST} FROM resources WHERE ${where} ORDER BY updated_at DESC, id DESC`,
    )
    .all(...params) as ResourceRow[];
}

export function countResourceRows(db: PlatformDatabase, query: ResourceListQuery = {}): number {
  const { where, params } = resourceListWhere(query);
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM resources WHERE ${where}`).get(...params)?.n);
}

export function resourceListStatsRows(db: PlatformDatabase): ResourceRow[] {
  return db
    .prepare(
      `SELECT id, kind, rule_type, enabled, source_url, ai_models, ai_model_type, ai_model
       FROM resources WHERE merged_into IS NULL`,
    )
    .all() as unknown as ResourceRow[];
}

const AI_MODEL_TYPES = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
] as const;

function rowAiTypes(row: ResourceRow): string[] {
  const entries = parseAiModelsColumn(row.ai_models) || [];
  const fallbackModel = String(row.ai_model || '').trim();
  const list = entries.length ? entries : fallbackModel ? [{ model: fallbackModel, type: '' }] : [];
  const resourceType = normalizeAiModelType(row.ai_model_type);
  return [
    ...new Set(
      list.map((entry) => normalizeAiModelType((entry as { type?: unknown }).type || resourceType)),
    ),
  ];
}

/** 资源列表全量统计（meta.stats，不受分页/搜索影响）。 */
export function resourceListStats(db: PlatformDatabase) {
  const rows = resourceListStatsRows(db);
  const stats = {
    total: rows.length,
    enabled: 0,
    disabled: 0,
    thirdParty: 0,
    kinds: Object.fromEntries(
      ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model'].map((kind) => [
        kind,
        0,
      ]),
    ) as Record<string, number>,
    ruleTypes: Object.fromEntries(['proxy', 'replace', 'toc'].map((type) => [type, 0])) as Record<
      string,
      number
    >,
    aiTypes: Object.fromEntries(AI_MODEL_TYPES.map((type) => [type, 0])) as Record<string, number>,
    aiEnabled: { all: 0, on: 0, off: 0 },
  };
  for (const row of rows) {
    const enabled = Boolean(row.enabled);
    if (enabled) stats.enabled += 1;
    else stats.disabled += 1;
    if (row.source_url) stats.thirdParty += 1;
    stats.kinds[row.kind] = (stats.kinds[row.kind] || 0) + 1;
    if (row.kind === 'rules') {
      const ruleType = row.rule_type || 'proxy';
      if (ruleType in stats.ruleTypes) stats.ruleTypes[ruleType] += 1;
    }
    if (row.kind === 'ai_model') {
      stats.aiEnabled.all += 1;
      stats.aiEnabled[enabled ? 'on' : 'off'] += 1;
      for (const type of rowAiTypes(row)) {
        if (type in stats.aiTypes) stats.aiTypes[type] += 1;
      }
    }
  }
  return stats;
}

/** AI 类型筛选：集群内存在该有效类型模型即命中。 */
export function rowMatchesAiType(row: ResourceRow, model: string): boolean {
  if (!model) return true;
  return rowAiTypes(row).includes(model);
}

/** 资源/聚合共享公开命名空间。 */
export function resourceSlugTaken(
  db: PlatformDatabase,
  slug: unknown,
  { resourceId = null, aggregateId = null }: SlugScope = {},
): boolean {
  const resource = db
    .prepare('SELECT id FROM resources WHERE slug = ? AND id <> ?')
    .get(String(slug), resourceId === null ? -1 : Number(resourceId));
  if (resource) return true;
  const aggregate = db
    .prepare('SELECT id FROM aggregates WHERE slug = ? AND id <> ?')
    .get(String(slug), aggregateId === null ? -1 : Number(aggregateId));
  return Boolean(aggregate);
}

export function assertSlugAvailable(
  db: PlatformDatabase,
  slug: unknown,
  options: SlugScope = {},
): void {
  if (resourceSlugTaken(db, slug, options)) {
    throw new HttpError(409, '该公开链接已被使用', {
      code: 'conflict',
      fieldErrors: [{ path: 'body.slug', message: '公开链接已被使用' }],
    });
  }
}

/** 未提交 slug 时随机生成 `prefix-8位base36`；冲突耗尽 409。 */
export function allocateResourceSlugV3(
  db: PlatformDatabase,
  { kind, ruleType = '', exists = null }: AllocateSlugOptions = {},
): string {
  const taken = (candidate: string) =>
    (typeof exists === 'function' ? exists(candidate) : false) || resourceSlugTaken(db, candidate);
  try {
    return allocateSlug({ prefix: resourceSlugPrefix(kind ?? '', ruleType), exists: taken });
  } catch (err) {
    const error = err as { code?: unknown } | null | undefined;
    if (error?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'conflict',
      });
    }
    throw err;
  }
}

/** 校验显式 slug（语法/保留字）；返回去空白后的值。 */
export function validateSubmittedSlug(slug: unknown, errors: string[]): string {
  const value = String(slug ?? '').trim();
  if (!value) return '';
  if (!isValidSlug(value) || isReservedSlug(value)) {
    errors.push('公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符');
  }
  return value;
}

function jsonString(value: string | null | undefined, fallback: unknown): unknown {
  if (value === null || value === undefined) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export function resourceContentStatsBytes(row: { content?: unknown } | null | undefined): number {
  return Buffer.byteLength(String(row?.content || ''), 'utf8');
}

export function parseJsonColumn(
  value: string | null | undefined,
  fallback: Record<string, unknown>,
): Record<string, unknown>;
export function parseJsonColumn(value: string | null | undefined, fallback: unknown): unknown;
export function parseJsonColumn(value: string | null | undefined, fallback: unknown): unknown {
  return jsonString(value, fallback);
}

/** AI 用量（day/month），周期按北京时间；无数据返回零结构。 */
export function readBudgetUsage(
  db: PlatformDatabase,
  scopeType: unknown,
  scopeId: unknown,
  periodType: unknown,
  now = Date.now(),
): BudgetUsage {
  const range = budgetPeriodRange(periodType, now);
  const row = db
    .prepare(
      `SELECT * FROM ai_usage_counters
        WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(range.key));
  return { ...usageFromRow(row), periodType, periodKey: range.key, resetAtMs: range.resetAtMs };
}

function finite(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function usageFromRow(
  row: Record<string, SqlRow[string]> | null | undefined,
): Omit<BudgetUsage, 'periodType' | 'periodKey' | 'resetAtMs'> {
  const tokensIn = finite(row?.tokens_in);
  const tokensOut = finite(row?.tokens_out);
  return {
    tokensIn,
    tokensOut,
    tokens: tokensIn + tokensOut,
    requests: finite(row?.requests),
    billableRequests: finite(row?.billable_requests),
    cost: finite(row?.cost),
    costUnknown: finite(row?.cost_unknown),
    characters: finite(row?.characters),
    audioSeconds: finite(row?.audio_seconds),
    images: finite(row?.images),
    videoSeconds: finite(row?.video_seconds),
    estimatedRequests: finite(row?.estimated_requests),
    softAlertAt: row?.soft_alert_at || '',
    hardAlertAt: row?.hard_alert_at || '',
    updatedAt: row?.updated_at || '',
  };
}

/** 24h 内 TVBox 直播频道缓存行（派生表，读取不写业务表）。 */
export function listCachedTvboxChannels(
  db: PlatformDatabase,
  resourceId: unknown,
  now = Date.now(),
): TvboxLiveChannelRow[] {
  const since = new Date(Number(now) - 24 * 60 * 60 * 1000).toISOString();
  return db
    .prepare(
      `SELECT * FROM tvbox_live_channels
        WHERE resource_id = ? AND created_at >= ?
        ORDER BY id ASC`,
    )
    .all(Number(resourceId), since) as TvboxLiveChannelRow[];
}

/** 规则格式预览需要的最小聚合行（只读，不含 token 的返回由路由负责）。 */
export function findAggregateRowForPreview(
  db: PlatformDatabase,
  id: unknown,
): AggregatePreviewRow | null {
  return (
    (db
      .prepare(
        `SELECT id, slug, name, kind, rule_ids, config, enabled, updated_at
           FROM aggregates WHERE id = ?`,
      )
      .get(Number(id)) as AggregatePreviewRow | undefined) || null
  );
}

export function listRuleRowsByIds(db: PlatformDatabase, ids: unknown): RuleRow[] {
  const list = Array.isArray(ids) ? ids.map(Number).filter((id) => id > 0) : [];
  if (!list.length) return [];
  const placeholders = list.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT id, name, slug, kind, rule_type, content, enabled, updated_at
         FROM resources WHERE id IN (${placeholders}) ORDER BY id ASC`,
    )
    .all(...list) as RuleRow[];
}
