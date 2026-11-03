import { db } from './db.js';
import { resolveClientIp } from './client-ip.js';

/*
 * 访问日志 / 操作日志 / 流量统计。
 *
 * 访问日志只由公开内容路由写入：订阅、代理规则、TVBox、AI 网关。
 * 工作台 API、静态资源与登录后的管理请求不进入访问日志，避免把管理员操作
 * 混进公开流量。查询串不落库，因此公开链接的 token 不会出现在日志里。
 */

export const ACCESS_RETENTION_DAYS = 90;
export const AUDIT_RETENTION_DAYS = 365;
export const TRAFFIC_RANGES = ['24h', '7d', '30d'];
export const ACCESS_LOG_RANGES = ['24h', '7d', '30d', '90d'];
export const AUDIT_RANGES = ['7d', '30d', '90d', 'all'];
export const ACCESS_KINDS = ['subscription', 'rules', 'tvbox', 'raw', 'ai'];

const RANGE_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

function truncate(value, max) {
  const text = String(value == null ? '' : value);
  return text.length > max ? text.slice(0, max) : text;
}

function safeDetail(detail) {
  if (!detail || typeof detail !== 'object') return '{}';
  try {
    return truncate(JSON.stringify(detail), 8000);
  } catch {
    return '{}';
  }
}

function parseDetail(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function targetId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function recordAccessLog({
  createdAt = new Date().toISOString(),
  kind,
  targetType,
  targetId: id,
  targetName = '',
  slug = '',
  variant = '',
  method = '',
  path = '',
  status = 0,
  bytes = 0,
  durationMs = 0,
  ip = '',
  userAgent = '',
  detail = {},
} = {}) {
  if (!kind || !targetType) return;
  try {
    db.prepare(
      `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant,
         method, path, status, bytes, duration_ms, ip, user_agent, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      createdAt,
      truncate(kind, 24),
      truncate(targetType, 24),
      targetId(id),
      truncate(targetName, 200),
      truncate(slug, 120),
      truncate(variant, 80),
      truncate(method, 12),
      truncate(path, 500),
      Math.max(0, Number(status) || 0),
      Math.max(0, Math.round(Number(bytes) || 0)),
      Math.max(0, Math.round(Number(durationMs) || 0)),
      truncate(ip, 80),
      truncate(userAgent, 300),
      safeDetail(detail)
    );
  } catch (err) {
    console.error('[logs] 写入访问日志失败:', err.message);
  }
}

export function recordAuditLog({
  createdAt = new Date().toISOString(),
  action,
  targetType = '',
  targetId: id,
  targetName = '',
  detail = {},
  username = '',
  ip = '',
  userAgent = '',
} = {}) {
  if (!action) return;
  try {
    db.prepare(
      `INSERT INTO audit_logs
        (created_at, action, target_type, target_id, target_name, detail,
         username, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      createdAt,
      truncate(action, 60),
      truncate(targetType, 24),
      targetId(id),
      truncate(targetName, 200),
      safeDetail(detail),
      truncate(username, 64),
      truncate(ip, 80),
      truncate(userAgent, 300)
    );
  } catch (err) {
    console.error('[logs] 写入操作日志失败:', err.message);
  }
}

function accessIp(req) {
  return resolveClientIp(req);
}

/** 在公开内容路由入口调用，给本次响应挂上访问日志上下文。 */
export function trackAccess(req, res) {
  if (res._accessTrack) return res._accessTrack;
  const startedAt = process.hrtime.bigint();
  const createdAt = new Date().toISOString();
  const socket = res.socket;
  const socketStart = socket?.bytesWritten || 0;
  const state = { context: null, finalized: false };
  res._accessTrack = state;

  const finalize = (aborted) => {
    if (state.finalized) return;
    state.finalized = true;
    const context = state.context;
    if (!context || !context.kind) return;
    const status = aborted && !res.writableFinished ? 499 : Number(res.statusCode) || 0;
    const written = socket?.bytesWritten ?? socketStart;
    const bytes = Math.max(0, written - socketStart);
    const durationMs = Math.max(0, Number(process.hrtime.bigint() - startedAt) / 1e6);
    recordAccessLog({
      ...context,
      createdAt,
      method: req.method || '',
      path: String(req.url || '').split('?')[0],
      status,
      bytes,
      durationMs,
      ip: accessIp(req),
      userAgent: req.headers['user-agent'] || '',
    });
  };

  res.once('finish', () => finalize(false));
  res.once('close', () => finalize(!res.writableFinished));
  return state;
}

/**
 * 给已解析出目标的公开请求补充日志信息；可多次调用，detail 会合并。
 */
export function setAccessContext(res, context = {}) {
  const state = res._accessTrack;
  if (!state) return;
  const current = state.context || {};
  state.context = {
    ...current,
    ...context,
    detail: { ...(current.detail || {}), ...(context.detail || {}) },
  };
}

function normalizeRange(value, allowed, fallback) {
  const range = String(value || '');
  return allowed.includes(range) ? range : fallback;
}

function sinceFor(range, now) {
  const ms = RANGE_MS[range];
  return ms ? new Date(now - ms).toISOString() : null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function localHourKey(date) {
  return `${localDateKey(date)}T${pad2(date.getHours())}`;
}

/** 统计窗口起点，与图表分桶保持同一边界。 */
function windowStart(range, now) {
  const start = new Date(now);
  if (range === '24h') {
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() - 23);
    return start;
  }
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((range === '7d' ? 7 : 30) - 1));
  return start;
}

/** 生成完整的桶列表，保证图表在无请求的时间段也有基线。 */
export function buildBuckets(range, now = Date.now()) {
  const start = windowStart(range, now);
  const buckets = [];
  if (range === '24h') {
    for (let i = 0; i < 24; i += 1) {
      const d = new Date(start);
      d.setHours(start.getHours() + i);
      buckets.push({
        key: localHourKey(d),
        label: `${pad2(d.getHours())}:00`,
      });
    }
    return buckets;
  }

  const days = range === '7d' ? 7 : 30;
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    buckets.push({
      key: localDateKey(d),
      label: `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    });
  }
  return buckets;
}

function bucketExpression(range) {
  return range === '24h'
    ? "strftime('%Y-%m-%dT%H', created_at, 'localtime')"
    : "strftime('%Y-%m-%d', created_at, 'localtime')";
}

export function getTrafficStats({ range: rawRange = '24h', now = Date.now() } = {}) {
  const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
  const buckets = buildBuckets(range, now);
  // 总量与图表使用同一个窗口，避免边界上的请求只计入总量却不显示在图表里。
  const since = windowStart(range, now).toISOString();

  const totals = db
    .prepare(
      `SELECT
         COUNT(*) AS requests,
         COALESCE(SUM(bytes), 0) AS bytes,
         COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
         COUNT(DISTINCT target_type || ':' || COALESCE(target_id, -1)) AS targets,
         COALESCE(SUM(CASE WHEN kind = 'ai' THEN 1 ELSE 0 END), 0) AS ai_requests
       FROM access_logs
       WHERE created_at >= ?`
    )
    .get(since);

  const bucketExpr = bucketExpression(range);
  const seriesRows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY bucket
        ORDER BY bucket`
    )
    .all(since);
  const byBucket = new Map(seriesRows.map((row) => [row.bucket, row]));
  const series = buckets.map((bucket) => {
    const row = byBucket.get(bucket.key);
    return {
      bucket: bucket.key,
      label: bucket.label,
      requests: Number(row?.requests) || 0,
      bytes: Number(row?.bytes) || 0,
      errors: Number(row?.errors) || 0,
    };
  });

  const kinds = db
    .prepare(
      `SELECT kind,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY kind
        ORDER BY requests DESC, kind`
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
    }));

  const targets = db
    .prepare(
      `SELECT kind, target_type, target_id, target_name, slug,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              MAX(created_at) AS last_at
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY kind, target_type, target_id, target_name, slug
        ORDER BY requests DESC, bytes DESC
        LIMIT 12`
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      targetType: row.target_type,
      targetId: row.target_id == null ? null : Number(row.target_id),
      targetName: row.target_name,
      slug: row.slug,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
      lastAt: row.last_at,
    }));

  const variants = db
    .prepare(
      `SELECT kind, variant,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY kind, variant
        ORDER BY requests DESC, bytes DESC
        LIMIT 12`
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      variant: row.variant,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
    }));

  return {
    range,
    since,
    totals: {
      requests: Number(totals?.requests) || 0,
      bytes: Number(totals?.bytes) || 0,
      errors: Number(totals?.errors) || 0,
      targets: Number(totals?.targets) || 0,
      aiRequests: Number(totals?.ai_requests) || 0,
    },
    series,
    kinds,
    targets,
    variants,
  };
}

function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
}

function accessFilters({ range, kind, status, q, now }) {
  const clauses = [];
  const params = [];
  const normalizedRange = normalizeRange(range, ACCESS_LOG_RANGES, '7d');
  const since = sinceFor(normalizedRange, now);
  if (since) {
    clauses.push('created_at >= ?');
    params.push(since);
  }
  const normalizedKind = ACCESS_KINDS.includes(kind) ? kind : '';
  if (normalizedKind) {
    clauses.push('kind = ?');
    params.push(normalizedKind);
  }
  if (status === 'error') clauses.push('status >= 400');
  else if (status === 'success') clauses.push('status < 400');
  const keyword = String(q || '').trim().slice(0, 100);
  if (keyword) {
    clauses.push(
      `(target_name LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\'
        OR path LIKE ? ESCAPE '\\' OR variant LIKE ? ESCAPE '\\')`
    );
    const pattern = likePattern(keyword);
    params.push(pattern, pattern, pattern, pattern);
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    range: normalizedRange,
  };
}

export function listAccessLogs({
  page = 1,
  pageSize = 50,
  range = '7d',
  kind = '',
  status = 'all',
  q = '',
  now = Date.now(),
} = {}) {
  const filters = accessFilters({ range, kind, status, q, now });
  const size = Math.min(100, Math.max(10, Number(pageSize) || 50));
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM access_logs ${filters.where}`).get(...filters.params).n
  ) || 0;
  const totalPages = Math.ceil(total / size);
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const items = db
    .prepare(
      `SELECT id, created_at, kind, target_type, target_id, target_name, slug,
              variant, method, path, status, bytes, duration_ms, ip, user_agent, detail
         FROM access_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...filters.params, size, offset)
    .map((row) => ({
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
      detail: parseDetail(row.detail),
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

function auditFilters({ range, q, now }) {
  const clauses = [];
  const params = [];
  const normalized = normalizeRange(range, AUDIT_RANGES, '30d');
  const since = sinceFor(normalized, now);
  if (since) {
    clauses.push('created_at >= ?');
    params.push(since);
  }
  const keyword = String(q || '').trim().slice(0, 100);
  if (keyword) {
    clauses.push(
      `(action LIKE ? ESCAPE '\\' OR target_name LIKE ? ESCAPE '\\'
        OR username LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')`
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
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM audit_logs ${filters.where}`).get(...filters.params).n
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
        LIMIT ? OFFSET ?`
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

export function pruneLogs(now = Date.now()) {
  const accessCutoff = new Date(now - ACCESS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const auditCutoff = new Date(now - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const access = db.prepare('DELETE FROM access_logs WHERE created_at < ?').run(accessCutoff).changes;
  const audit = db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(auditCutoff).changes;
  return { access: Number(access) || 0, audit: Number(audit) || 0 };
}

export function startLogRetention() {
  const removed = pruneLogs();
  if (removed.access || removed.audit) {
    console.log(
      `[logs] 已清理过期日志：访问 ${removed.access} 条，操作 ${removed.audit} 条`
    );
  }
  const timer = setInterval(() => {
    try {
      pruneLogs();
    } catch (err) {
      console.error('[logs] 清理日志失败:', err.message);
    }
  }, 6 * 60 * 60 * 1000);
  timer.unref?.();
  return timer;
}
