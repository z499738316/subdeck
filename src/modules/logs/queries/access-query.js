/*
 * 访问日志查询实现（3.0-B3a 参数化）。
 *
 * 过滤 SQL、LIKE 转义与排序口径只有这一份；分页边界/空集合语义/是否返回
 * requestId 由调用方注入。旧门面 access.js 用旧 db + 10–100/空 totalPages=0
 * 绑定默认实例；3.0 路由用 initDb 连接 + 1–200/空 totalPages=1/requestId。
 */
import { parseDetail } from '../../../infra/access-log-detail.js';
import { accessFilters } from './filters.js';

/* 与 AI 消耗统计同一归属口径，供详情抽屉展示渠道名（不写进 model 列）。 */
function channelNameOf(resourceById, resourceBySlug, detail) {
  if (!detail || typeof detail !== 'object') return '未记录渠道';
  const id = Number(detail.resource_id);
  if (Number.isInteger(id) && id > 0 && resourceById.has(id)) {
    return resourceById.get(id);
  }
  if (detail.resource_id == null) {
    const slug = String(detail.resource_slug || '');
    if (slug && resourceBySlug.has(slug)) return resourceBySlug.get(slug);
  }
  const historical =
    String(detail.upstream_resource || '').trim() || String(detail.modelName || '').trim();
  return historical || '未记录渠道';
}

function channelResolver(db) {
  const aiResources = db
    .prepare(`SELECT id, slug, name FROM resources WHERE kind = 'ai_model'`)
    .all();
  const resourceById = new Map(
    aiResources.map((row) => [Number(row.id), String(row.name || '').trim()]),
  );
  const resourceBySlug = new Map(
    aiResources.map((row) => [String(row.slug || ''), String(row.name || '').trim()]),
  );
  return (detail) => channelNameOf(resourceById, resourceBySlug, detail);
}

/* S6-Opt-3：只有 AI 行才解析 resources；非 AI 列表 0 次查询。 */
function lazyChannelResolver(db) {
  let resolveChannel = null;
  return (detail) => {
    if (!resolveChannel) resolveChannel = channelResolver(db);
    return resolveChannel(detail);
  };
}

function mapAccessRow(row, channelOf, includeRequestId) {
  const detail = parseDetail(row.detail);
  const item = {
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
    detail,
  };
  if (includeRequestId) item.requestId = String(row.request_id || '');
  return item;
}

function buildAccessPage(deps, options) {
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
    now = Date.now(),
  } = options;
  const { db, pageSizeMin = 10, pageSizeMax = 100, emptyTotalPages = 0 } = deps;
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
    db,
    now,
  });
  const size = Math.min(pageSizeMax, Math.max(pageSizeMin, Number(pageSize) || 50));
  const total =
    Number(
      db.prepare(`SELECT COUNT(*) AS n FROM access_logs ${filters.where}`).get(...filters.params).n,
    ) || 0;
  const totalPages = Math.max(emptyTotalPages, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  return { filters, size, total, totalPages, current, offset: (current - 1) * size };
}

function fetchAccessItems(deps, page) {
  const { db, includeRequestId = false } = deps;
  const { filters, size, offset } = page;
  const channelOf = lazyChannelResolver(db);
  const columns = `id, created_at, kind, target_type, target_id, target_name, slug,
              variant, method, path, status, bytes, duration_ms, ip, user_agent,
              model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
              detail${includeRequestId ? ', request_id' : ''}`;
  return db
    .prepare(
      `SELECT ${columns}
         FROM access_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...filters.params, size, offset)
    .map((row) => mapAccessRow(row, channelOf, includeRequestId));
}

function accessKeyOptions(deps, options) {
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
  return db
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
    .all(...filters.params)
    .map((row) => ({
      id: Number(row.id),
      name: String(row.name || ''),
      aggregateId: row.aggregate_id == null ? null : Number(row.aggregate_id),
      aggregateName: String(row.aggregate_name || ''),
    }));
}

function runAccessQuery(deps, options = {}) {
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

export function createAccessLogQuery(deps) {
  return { queryAccessLogs: (options) => runAccessQuery(deps, options) };
}
