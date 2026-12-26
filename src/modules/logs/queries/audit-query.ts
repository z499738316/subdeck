/*
 * 操作日志查询实现（3.0-B3a 参数化）：过滤 SQL / LIKE 转义 / 排序口径唯一；
 * 分页边界、空集合 totalPages 与 requestId 是否返回由调用方注入。
 * 旧门面 audit.js 绑定旧 db + 10–100 / totalPages=0；3.0 路由绑定 3.0 库。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { parseDetail } from '../../../infra/access-log-detail.js';
import { normalizeRange } from '../traffic-stats/window.js';
import { likePattern, sinceFor } from './filters.js';

export const AUDIT_RANGES = ['7d', '30d', '90d', 'all'];
/** 单次导出上限：避免一次请求把整张审计表读进内存或生成超大响应。 */
export const AUDIT_EXPORT_MAX_ROWS = 10_000;

/* audit_logs 的 SQL 列形状（detail 为 JSON 文本，request_id 由调用方决定是否选出）。 */
interface AuditLogRow {
  id?: unknown;
  created_at?: unknown;
  action?: unknown;
  target_type?: unknown;
  target_id?: unknown;
  target_name?: unknown;
  detail?: unknown;
  username?: unknown;
  ip?: unknown;
  user_agent?: unknown;
  request_id?: unknown;
}

interface AuditLogItem {
  id: number;
  createdAt: unknown;
  action: unknown;
  targetType: unknown;
  targetId: number | null;
  targetName: unknown;
  detail: Record<string, unknown>;
  username: unknown;
  ip: unknown;
  userAgent: unknown;
  requestId?: string;
}

/* HTTP query 原样进入本文件：字段一律 unknown，类型由下方运行期守卫判定。 */
interface AuditFilterInput {
  range?: unknown;
  q?: unknown;
  now: number;
  /** 批次 6（T26-02 终审）：能力侧把关键词限定在出参字段（action/target_name）。 */
  qScope?: unknown;
}

interface AuditFilters {
  where: string;
  params: Array<string | number>;
  range: string;
}

interface AuditQueryDeps {
  db: PlatformDatabase;
  pageSizeMin?: number;
  pageSizeMax?: number;
  emptyTotalPages?: number;
  includeRequestId?: boolean;
}

interface AuditQueryOptions {
  page?: unknown;
  pageSize?: unknown;
  range?: unknown;
  q?: unknown;
  /** 批次 6：'output' 时关键词只匹配出参字段（能力侧专用；HTTP 查询不传）。 */
  qScope?: unknown;
  now?: number;
}

interface AuditExportOptions {
  range?: unknown;
  q?: unknown;
  now?: number;
  maxRows?: unknown;
}

function mapRow(row: AuditLogRow, includeRequestId: boolean | undefined): AuditLogItem {
  const item: AuditLogItem = {
    id: Number(row.id),
    createdAt: row.created_at,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id == null ? null : Number(row.target_id),
    targetName: row.target_name,
    detail: parseDetail(row.detail) as Record<string, unknown>, // 动态 JSON detail（parseDetail 只返回对象）
    username: row.username,
    ip: row.ip,
    userAgent: row.user_agent,
  };
  if (includeRequestId) item.requestId = String(row.request_id || '');
  return item;
}

function auditFilters({ range, q, now, qScope }: AuditFilterInput): AuditFilters {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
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
    const pattern = likePattern(keyword);
    if (qScope === 'output') {
      // 批次 6（T26-02 终审）：能力出参只有 action/target_type/target_id/target_name——
      // username/detail 不在出参，按其匹配命中数会构成推断通道；管理页查询不变。
      clauses.push(`(action LIKE ? ESCAPE '\\' OR target_name LIKE ? ESCAPE '\\')`);
      params.push(pattern, pattern);
    } else {
      clauses.push(
        `(action LIKE ? ESCAPE '\\' OR target_name LIKE ? ESCAPE '\\'
        OR username LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')`,
      );
      params.push(pattern, pattern, pattern, pattern);
    }
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    range: normalized,
  };
}

function runAuditQuery(deps: AuditQueryDeps, options: AuditQueryOptions = {}) {
  const { page = 1, pageSize = 50, range = '30d', q = '', now = Date.now() } = options;
  const {
    db,
    pageSizeMin = 10,
    pageSizeMax = 100,
    emptyTotalPages = 0,
    includeRequestId = false,
  } = deps;
  const filters = auditFilters({ range, q, now, qScope: options.qScope });
  const size = Math.min(pageSizeMax, Math.max(pageSizeMin, Number(pageSize) || 50));
  const countRow = db
    .prepare(`SELECT COUNT(*) AS n FROM audit_logs ${filters.where}`)
    .get(...filters.params) as { n: number };
  const total = Number(countRow.n) || 0;
  const totalPages = Math.max(emptyTotalPages, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const columns = `id, created_at, action, target_type, target_id, target_name,
              detail, username, ip, user_agent${includeRequestId ? ', request_id' : ''}`;
  const items = (
    db
      .prepare(
        `SELECT ${columns}
         FROM audit_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
      )
      // SQL 列形状（SELECT 列见上方 columns）。
      .all(...filters.params, size, offset) as AuditLogRow[]
  ).map((row) => mapRow(row, includeRequestId));
  return { items, total, page: current, pageSize: size, totalPages, range: filters.range };
}

function runAuditExport(deps: AuditQueryDeps, options: AuditExportOptions = {}) {
  const { range = '30d', q = '', now = Date.now(), maxRows = AUDIT_EXPORT_MAX_ROWS } = options;
  const filters = auditFilters({ range, q, now });
  const limit =
    Number.isInteger(maxRows) && (maxRows as number) > 0 // 动态 query：Number.isInteger 已判定整数
      ? Math.min(maxRows as number, AUDIT_EXPORT_MAX_ROWS) // 同一守卫内已判定 > 0，再由 Math.min 夹到上限
      : AUDIT_EXPORT_MAX_ROWS;
  const columns = `id, created_at, action, target_type, target_id, target_name,
              detail, username, ip, user_agent${deps.includeRequestId ? ', request_id' : ''}`;
  const rows = (
    deps.db
      .prepare(
        `SELECT ${columns}
         FROM audit_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
      )
      // SQL 列形状（SELECT 列见上方 columns）。
      .all(...filters.params, limit + 1) as AuditLogRow[]
  ).map((row) => mapRow(row, deps.includeRequestId));
  const truncated = rows.length > limit;
  return { rows: truncated ? rows.slice(0, limit) : rows, truncated, range: filters.range };
}

export function createAuditLogQuery(deps: AuditQueryDeps) {
  return {
    queryAuditLogs: (options: AuditQueryOptions) => runAuditQuery(deps, options),
    exportAuditLogs: (options: AuditExportOptions) => runAuditExport(deps, options),
  };
}
