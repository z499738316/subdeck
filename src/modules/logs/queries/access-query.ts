/*
 * 访问日志查询实现（3.0-B3a 参数化）。
 *
 * 过滤 SQL、LIKE 转义与排序口径只有这一份；分页边界/空集合语义/是否返回
 * requestId 由调用方注入。旧门面 access.js 用旧 db + 10–100/空 totalPages=0
 * 绑定默认实例；3.0 路由用 initDb 连接 + 1–200/空 totalPages=1/requestId。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import { parseDetail } from '../../../infra/access-log-detail.js';
import { withoutAttributionDetail } from '../../../shared/ai/attribution-codec.js';
import { ACCESS_LOG_RANGES, accessFilters, rangeDays } from './filters.js';
import { normalizeRange } from '../traffic-stats/window.js';

type AccessFilters = ReturnType<typeof accessFilters>;

type ChannelOf = (detail: Record<string, unknown>) => string;

/* resources 的 SQL 列形状（仅 AI 资源归属解析用到）。 */
interface AiResourceRow {
  id?: unknown;
  slug?: unknown;
  name?: unknown;
}

/* access_logs 的 SQL 列形状（SELECT 列见各查询的 columns；request_id 可选）。 */
interface AccessLogRow {
  id?: unknown;
  created_at?: unknown;
  kind?: unknown;
  target_type?: unknown;
  target_id?: unknown;
  target_name?: unknown;
  slug?: unknown;
  variant?: unknown;
  method?: unknown;
  path?: unknown;
  status?: unknown;
  bytes?: unknown;
  duration_ms?: unknown;
  ip?: unknown;
  user_agent?: unknown;
  model?: string | null;
  upstream_model?: string | null;
  input_tokens?: unknown;
  output_tokens?: unknown;
  is_stream?: unknown;
  first_byte_ms?: unknown;
  detail?: unknown;
  request_id?: unknown;
}

interface AccessLogItem {
  id: number;
  createdAt: unknown;
  kind: unknown;
  targetType: unknown;
  targetId: number | null;
  targetName: unknown;
  slug: unknown;
  variant: unknown;
  method: unknown;
  path: unknown;
  status: number;
  bytes: number;
  durationMs: number;
  ip: unknown;
  userAgent: unknown;
  model: string;
  upstreamModel: string;
  inputTokens: number;
  outputTokens: number;
  isStream: boolean;
  firstByteMs: number;
  channelName: string;
  accessKeyId: number | null;
  accessKeyName: string;
  accessKeyMask: string;
  detail: Record<string, unknown>;
  requestId?: string;
}

/* access_key 聚合行的 SQL 列形状。 */
interface AccessKeySqlRow {
  id?: unknown;
  name?: unknown;
  aggregate_id?: unknown;
  aggregate_name?: unknown;
}

interface AccessKeyOption {
  id: number;
  name: string;
  aggregateId: number | null;
  aggregateName: string;
}

interface AccessQueryDeps {
  db: PlatformDatabase;
  pageSizeMin?: number;
  pageSizeMax?: number;
  emptyTotalPages?: number;
  includeRequestId?: boolean;
  readRetentionDays?: () => number;
  now?: number;
}

/* HTTP query 原样进入本文件：字段一律 unknown，类型由下方运行期守卫判定。 */
interface AccessQueryOptions {
  page?: unknown;
  pageSize?: unknown;
  range?: unknown;
  kind?: unknown;
  status?: unknown;
  q?: unknown;
  model?: unknown;
  stream?: unknown;
  resourceId?: unknown;
  resourceSlug?: unknown;
  channel?: unknown;
  accessKeyId?: unknown;
  retried?: unknown;
  failover?: unknown;
  errorCategory?: unknown;
  now?: number;
}

interface AccessPage {
  filters: AccessFilters;
  size: number;
  total: number;
  totalPages: number;
  current: number;
  offset: number;
}

/* 与 AI 消耗统计同一归属口径，供详情抽屉展示渠道名（不写进 model 列）。 */
function channelNameOf(
  resourceById: Map<number, string>,
  resourceBySlug: Map<string, string>,
  detail: Record<string, unknown>,
): string {
  if (!detail || typeof detail !== 'object') return '未记录渠道';
  const id = Number(detail.resource_id);
  if (Number.isInteger(id) && id > 0 && resourceById.has(id)) {
    const name = resourceById.get(id);
    if (name !== undefined) return name;
  }
  if (detail.resource_id == null) {
    const slug = String(detail.resource_slug || '');
    if (slug && resourceBySlug.has(slug)) {
      const name = resourceBySlug.get(slug);
      if (name !== undefined) return name;
    }
  }
  const historical =
    String(detail.upstream_resource || '').trim() || String(detail.modelName || '').trim();
  return historical || '未记录渠道';
}

function channelResolver(db: PlatformDatabase): ChannelOf {
  const aiResources = db
    .prepare(`SELECT id, slug, name FROM resources WHERE kind = 'ai_model'`)
    .all() as AiResourceRow[]; // SQL 列形状（id/slug/name）
  const resourceById = new Map(
    aiResources.map((row): [number, string] => [Number(row.id), String(row.name || '').trim()]),
  );
  const resourceBySlug = new Map(
    aiResources.map((row): [string, string] => [
      String(row.slug || ''),
      String(row.name || '').trim(),
    ]),
  );
  return (detail) => channelNameOf(resourceById, resourceBySlug, detail);
}

/* S6-Opt-3：只有 AI 行才解析 resources；非 AI 列表 0 次查询。 */
function lazyChannelResolver(db: PlatformDatabase): ChannelOf {
  let resolveChannel: ChannelOf | null = null;
  return (detail) => {
    if (!resolveChannel) resolveChannel = channelResolver(db);
    return resolveChannel(detail);
  };
}

function mapAccessRow(
  row: AccessLogRow,
  channelOf: ChannelOf,
  includeRequestId: boolean,
): AccessLogItem {
  const detail = parseDetail(row.detail) as Record<string, unknown>; // 动态 JSON detail（parseDetail 只返回对象）
  const item: AccessLogItem = {
    id: Number(row.id),
    createdAt: row.created_at,
    kind: row.kind,
    targetType: row.target_type,
    targetId: row.target_id == null ? null : Number(row.target_id),
    targetName: row.target_name,
    slug: row.slug,
    variant: row.variant,
    method: row.method,
    path: row.path,
    status: Number(row.status) || 0,
    bytes: Number(row.bytes) || 0,
    durationMs: Number(row.duration_ms) || 0,
    ip: row.ip,
    userAgent: row.user_agent,
    model: row.model || '',
    upstreamModel: row.upstream_model || '',
    inputTokens: Number(row.input_tokens) || 0,
    outputTokens: Number(row.output_tokens) || 0,
    isStream: Number(row.is_stream) === 1,
    firstByteMs: Number(row.first_byte_ms) || 0,
    channelName: row.kind === 'ai' ? channelOf(detail) : '',
    accessKeyId: Number.isInteger(Number(detail?.access_key_id))
      ? Number(detail.access_key_id)
      : null,
    accessKeyName: String(detail?.access_key_name || ''),
    accessKeyMask: String(detail?.access_key_mask || ''),
    detail: withoutAttributionDetail(detail),
  };
  if (includeRequestId) item.requestId = String(row.request_id || '');
  return item;
}

/*
 * 查询范围不得超过当前日志保留期：读设置后立即拒绝（不进入 SQL），
 * 错误码/文案与前端错误态一致；保留期非法时回落默认 90 天。
 */
function assertRangeWithinRetention(range: unknown, readRetentionDays?: () => number): void {
  if (typeof readRetentionDays !== 'function') return;
  const normalized = normalizeRange(range, ACCESS_LOG_RANGES, '7d');
  const days = rangeDays(normalized);
  if (days === null) return;
  const rawRetention = Number(readRetentionDays());
  const retentionDays =
    Number.isSafeInteger(rawRetention) && rawRetention >= 1 && rawRetention <= 365
      ? rawRetention
      : 90;
  if (days <= retentionDays) return;
  const message = `查询范围超过当前保留期（${retentionDays} 天）；改选较小范围，或到「日志设置」调整保留期。`;
  throw new HttpError(422, message, {
    code: 'invalid_range',
    fieldErrors: [{ path: 'query.range', message }],
  });
}

function buildAccessPage(deps: AccessQueryDeps, options: AccessQueryOptions): AccessPage {
  const {
    page = 1,
    pageSize = 50,
    range = '7d',
    kind = '',
    status = 'all',
    q = '',
    model = '',
    stream = '',
    resourceId = '',
    resourceSlug = '',
    channel = '',
    accessKeyId = '',
    retried,
    failover,
    errorCategory,
    now = Date.now(),
  } = options;
  const { db, pageSizeMin = 10, pageSizeMax = 100, emptyTotalPages = 0 } = deps;
  assertRangeWithinRetention(range, deps.readRetentionDays);
  const filters = accessFilters({
    range,
    kind,
    status,
    q,
    model,
    stream,
    resourceId,
    resourceSlug,
    channel,
    accessKeyId,
    retried,
    failover,
    errorCategory,
    db,
    now,
  });
  const size = Math.min(pageSizeMax, Math.max(pageSizeMin, Number(pageSize) || 50));
  const countRow = db
    .prepare(`SELECT COUNT(*) AS n FROM access_logs ${filters.where}`)
    .get(...filters.params) as { n: number };
  const total = Number(countRow.n) || 0;
  const totalPages = Math.max(emptyTotalPages, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  return { filters, size, total, totalPages, current, offset: (current - 1) * size };
}

function fetchAccessItems(deps: AccessQueryDeps, page: AccessPage): AccessLogItem[] {
  const { db, includeRequestId = false } = deps;
  const { filters, size, offset } = page;
  const channelOf = lazyChannelResolver(db);
  const columns = `id, created_at, kind, target_type, target_id, target_name, slug,
              variant, method, path, status, bytes, duration_ms, ip, user_agent,
              model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
              detail${includeRequestId ? ', request_id' : ''}`;
  return (
    (
      db
        .prepare(
          `SELECT ${columns}
         FROM access_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
        )
        // SQL 列形状（SELECT 列见上方 columns）。
        .all(...filters.params, size, offset) as AccessLogRow[]
    ).map((row) => mapAccessRow(row, channelOf, includeRequestId))
  );
}

function accessKeyOptions(deps: AccessQueryDeps, options: AccessQueryOptions): AccessKeyOption[] {
  const { db, now = Date.now() } = deps;
  const filters = accessFilters({
    range: options.range,
    kind: options.kind,
    status: options.status,
    q: options.q,
    model: options.model,
    stream: options.stream,
    resourceId: options.resourceId,
    resourceSlug: options.resourceSlug,
    channel: options.channel,
    db,
    now,
  });
  const where = filters.where ? `${filters.where} AND` : 'WHERE';
  return (
    (
      db
        .prepare(
          `SELECT json_extract(detail, '$.access_key_id') AS id,
              MAX(json_extract(detail, '$.access_key_name')) AS name,
              target_id AS aggregate_id,
              MAX(target_name) AS aggregate_name,
              COUNT(*) AS n
         FROM access_logs ${where} json_valid(detail)
              AND json_extract(detail, '$.access_key_id') IS NOT NULL
        GROUP BY id, aggregate_id ORDER BY n DESC LIMIT 100`,
        )
        // SQL 列形状（结果列别名见上方 SELECT）。
        .all(...filters.params) as AccessKeySqlRow[]
    ).map((row) => ({
      id: Number(row.id),
      name: String(row.name || ''),
      aggregateId: row.aggregate_id == null ? null : Number(row.aggregate_id),
      aggregateName: String(row.aggregate_name || ''),
    }))
  );
}

function runAccessQuery(deps: AccessQueryDeps, options: AccessQueryOptions = {}) {
  const page = buildAccessPage(deps, options);
  const retain = deps.readRetentionDays;
  return {
    items: fetchAccessItems(deps, page),
    total: page.total,
    page: page.current,
    pageSize: page.size,
    totalPages: page.totalPages,
    range: page.filters.range,
    retentionDays: typeof retain === 'function' ? retain() : null,
    accessKeys: accessKeyOptions(deps, options),
  };
}

export function createAccessLogQuery(deps: AccessQueryDeps) {
  return { queryAccessLogs: (options: AccessQueryOptions) => runAccessQuery(deps, options) };
}
