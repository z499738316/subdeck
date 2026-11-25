/*
 * 访问日志列表查询（S4-11 自 src/logs.js 原样移出）。分页钳制（pageSize
 * 10..100、page 收敛到 totalPages）与 ORDER BY created_at DESC, id DESC 的
 * 排序口径在此唯一决定；读接口先落库的行为在 src/logs.js 门面包装完成。
 */
import { db } from '../../../db.js';
import { readLogRetentionDays } from '../../../settings.js';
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

function channelResolver() {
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

/*
 * S6-Opt-3：channelResolver 惰性化。只有 mapAccessRow 处理 kind='ai' 行时才会
 * 第一次调用本函数，并在同一个列表查询内只解析一次 resources；非 AI 列表
 * 不再产生 resources 查询（0 次），AI 列表仍只查 1 次。
 */
function lazyChannelResolver() {
  let resolveChannel = null;
  return (detail) => {
    if (!resolveChannel) resolveChannel = channelResolver();
    return resolveChannel(detail);
  };
}

function mapAccessRow(row, channelOf) {
  const detail = parseDetail(row.detail);
  return {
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
    // 1.13.0 AI 消耗指标列；历史行是默认值（model=''、tokens=0）。
    model: row.model || '',
    upstreamModel: row.upstream_model || '',
    inputTokens: Number(row.input_tokens) || 0,
    outputTokens: Number(row.output_tokens) || 0,
    isStream: Number(row.is_stream) === 1,
    firstByteMs: Number(row.first_byte_ms) || 0,
    channelName: row.kind === 'ai' ? channelOf(detail) : '',
    detail,
  };
}

export function queryAccessLogs({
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
  now = Date.now(),
} = {}) {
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
    now,
  });
  const size = Math.min(100, Math.max(10, Number(pageSize) || 50));
  const total =
    Number(
      db.prepare(`SELECT COUNT(*) AS n FROM access_logs ${filters.where}`).get(...filters.params).n,
    ) || 0;
  const totalPages = Math.ceil(total / size);
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const channelOf = lazyChannelResolver();
  const items = db
    .prepare(
      `SELECT id, created_at, kind, target_type, target_id, target_name, slug,
              variant, method, path, status, bytes, duration_ms, ip, user_agent,
              model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
              detail
         FROM access_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...filters.params, size, offset)
    .map((row) => mapAccessRow(row, channelOf));

  return {
    items,
    total,
    page: current,
    pageSize: size,
    totalPages,
    range: filters.range,
    // 生效的访问日志保留天数（设置页可调 7-365），前端脚注文案用。
    retentionDays: readLogRetentionDays(),
  };
}
