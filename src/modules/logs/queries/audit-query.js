/*
 * 操作日志查询实现（3.0-B3a 参数化）：过滤 SQL / LIKE 转义 / 排序口径唯一；
 * 分页边界、空集合 totalPages 与 requestId 是否返回由调用方注入。
 * 旧门面 audit.js 绑定旧 db + 10–100 / totalPages=0；3.0 路由绑定 3.0 库。
 */
import { parseDetail } from '../../../infra/access-log-detail.js';
import { normalizeRange } from '../traffic-stats/window.js';
import { likePattern, sinceFor } from './filters.js';

export const AUDIT_RANGES = ['7d', '30d', '90d', 'all'];
/** 单次导出上限：避免一次请求把整张审计表读进内存或生成超大响应。 */
export const AUDIT_EXPORT_MAX_ROWS = 10_000;

function mapRow(row, includeRequestId) {
  const item = {
    id: Number(row.id),
    createdAt: row.created_at,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id == null ? null : Number(row.target_id),
    targetName: row.target_name,
    detail: parseDetail(row.detail),
    username: row.username,
    ip: row.ip,
    userAgent: row.user_agent,
  };
  if (includeRequestId) item.requestId = String(row.request_id || '');
  return item;
}

function auditFilters({ range, q, now }) {
  const clauses = [];
  const params = [];
  const normalized = normalizeRange(range, AUDIT_RANGES, '30d');
  const since = sinceFor(normalized, now);
  if (since) {
    clauses.push('created_at >= ?');
    params.push(since);
  }
  const keyword = String(q || '')
    .trim()
    .slice(0, 100);
  if (keyword) {
    clauses.push(
      `(action LIKE ? ESCAPE '\\' OR target_name LIKE ? ESCAPE '\\'
        OR username LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')`,
    );
    const pattern = likePattern(keyword);
    params.push(pattern, pattern, pattern, pattern);
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    range: normalized,
  };
}

function runAuditQuery(deps, options = {}) {
  const { page = 1, pageSize = 50, range = '30d', q = '', now = Date.now() } = options;
  const {
    db,
    pageSizeMin = 10,
    pageSizeMax = 100,
    emptyTotalPages = 0,
    includeRequestId = false,
  } = deps;
  const filters = auditFilters({ range, q, now });
  const size = Math.min(pageSizeMax, Math.max(pageSizeMin, Number(pageSize) || 50));
  const total =
    Number(
      db.prepare(`SELECT COUNT(*) AS n FROM audit_logs ${filters.where}`).get(...filters.params).n,
    ) || 0;
  const totalPages = Math.max(emptyTotalPages, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const columns = `id, created_at, action, target_type, target_id, target_name,
              detail, username, ip, user_agent${includeRequestId ? ', request_id' : ''}`;
  const items = db
    .prepare(
      `SELECT ${columns}
         FROM audit_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...filters.params, size, offset)
    .map((row) => mapRow(row, includeRequestId));
  return { items, total, page: current, pageSize: size, totalPages, range: filters.range };
}

function runAuditExport(deps, options = {}) {
  const { range = '30d', q = '', now = Date.now(), maxRows = AUDIT_EXPORT_MAX_ROWS } = options;
  const filters = auditFilters({ range, q, now });
  const limit =
    Number.isInteger(maxRows) && maxRows > 0
      ? Math.min(maxRows, AUDIT_EXPORT_MAX_ROWS)
      : AUDIT_EXPORT_MAX_ROWS;
  const columns = `id, created_at, action, target_type, target_id, target_name,
              detail, username, ip, user_agent${deps.includeRequestId ? ', request_id' : ''}`;
  const rows = deps.db
    .prepare(
      `SELECT ${columns}
         FROM audit_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
    )
    .all(...filters.params, limit + 1)
    .map((row) => mapRow(row, deps.includeRequestId));
  const truncated = rows.length > limit;
  return { rows: truncated ? rows.slice(0, limit) : rows, truncated, range: filters.range };
}

export function createAuditLogQuery(deps) {
  return {
    queryAuditLogs: (options) => runAuditQuery(deps, options),
    exportAuditLogs: (options) => runAuditExport(deps, options),
  };
}
