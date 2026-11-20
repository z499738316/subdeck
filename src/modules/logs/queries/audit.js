/*
 * 操作日志（audit）的查询过滤与列表（S4-11 自 src/logs.js 原样移出）。
 * audit 是同步写库，读路径不需要先 flush；'all' 档 since 为 null（无时间条件）。
 */
import { db } from '../../../db.js';
import { parseDetail } from '../../../infra/access-log-detail.js';
import { normalizeRange } from '../traffic-stats/window.js';
import { likePattern, sinceFor } from './filters.js';

export const AUDIT_RANGES = ['7d', '30d', '90d', 'all'];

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

export function listAuditLogs({
  page = 1,
  pageSize = 50,
  range = '30d',
  q = '',
  now = Date.now(),
} = {}) {
  const filters = auditFilters({ range, q, now });
  const size = Math.min(100, Math.max(10, Number(pageSize) || 50));
  const total =
    Number(
      db.prepare(`SELECT COUNT(*) AS n FROM audit_logs ${filters.where}`).get(...filters.params).n,
    ) || 0;
  const totalPages = Math.ceil(total / size);
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const items = db
    .prepare(
      `SELECT id, created_at, action, target_type, target_id, target_name,
              detail, username, ip, user_agent
         FROM audit_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...filters.params, size, offset)
    .map((row) => ({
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
    }));

  return {
    items,
    total,
    page: current,
    pageSize: size,
    totalPages,
    range: filters.range,
  };
}
