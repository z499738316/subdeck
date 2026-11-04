import { db } from './db.js';
import { resolveClientIp } from './client-ip.js';
import { readLogRetentionDays } from './settings.js';

/*
 * 访问日志 / 操作日志 / 流量统计。
 *
 * 访问日志只由公开内容路由写入：订阅、代理规则、TVBox、AI 网关。
 * 工作台 API、静态资源与登录后的管理请求不进入访问日志，避免把管理员操作
 * 混进公开流量。查询串不落库，因此公开链接的 token 不会出现在日志里。
 */

/*
 * ACCESS_RETENTION_DAYS 现在是「默认」保留天数：实际清理由设置页
 * log_retention_days（7-365，settings.js readLogRetentionDays）驱动，
 * 未设置/非法回落 90。操作日志固定 365 天不可调。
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

function nonNegInt(value) {
  return Math.max(0, Math.round(Number(value) || 0));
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
  model = '',
  upstreamModel = '',
  inputTokens = 0,
  outputTokens = 0,
  isStream = false,
  firstByteMs = 0,
  detail = {},
} = {}) {
  if (!kind || !targetType) return;
  try {
    db.prepare(
      `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant,
         method, path, status, bytes, duration_ms, ip, user_agent,
         model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
         detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      nonNegInt(status),
      nonNegInt(bytes),
      nonNegInt(durationMs),
      truncate(ip, 80),
      truncate(userAgent, 300),
      truncate(model, 120),
      truncate(upstreamModel, 120),
      nonNegInt(inputTokens),
      nonNegInt(outputTokens),
      isStream ? 1 : 0,
      nonNegInt(firstByteMs),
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

/*
 * 图表分桶使用客户端上报的时区偏移（分钟，东八区 = 480），不再依赖容器
 * TZ / Node 进程本地时间：生产容器 TZ=UTC 时，旧实现按 UTC 分桶，而日志
 * 列表由前端按浏览器本地时间显示，两者相差 8 小时；7d/30d 的「天」边界
 * 也会把北京时间 0-8 点的请求归进前一天。
 * 校验：只接受 [-1439, 1439] 的整数；缺省、'abc'、越界等一律回落 0（UTC，
 * 向后兼容不带 tz 参数的老客户端）。
 */
function normalizeTzMinutes(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < -1439 || n > 1439) return 0;
  return n;
}

/** 把真实时间点平移 tz 分钟后用 UTC getter 读出的「UTC+tz 墙钟」日期键。 */
function tzDateKey(wall) {
  return `${wall.getUTCFullYear()}-${pad2(wall.getUTCMonth() + 1)}-${pad2(wall.getUTCDate())}`;
}

function tzHourKey(wall) {
  return `${tzDateKey(wall)}T${pad2(wall.getUTCHours())}`;
}

/**
 * 统计窗口起点（返回真实 UTC 时刻）。先把 now 平移进「UTC+tz」墙钟空间做
 * 小时/天截断，再平移回来，保证窗口边界对齐用户本地的整点/午夜。
 */
function windowStart(range, now, tzMinutes = 0) {
  const tz = normalizeTzMinutes(tzMinutes);
  const wall = new Date(now + tz * 60000);
  if (range === '24h') {
    wall.setUTCHours(wall.getUTCHours() - 23, 0, 0, 0);
  } else {
    wall.setUTCHours(0, 0, 0, 0);
    wall.setUTCDate(wall.getUTCDate() - ((range === '7d' ? 7 : 30) - 1));
  }
  return new Date(wall.getTime() - tz * 60000);
}

/**
 * 生成完整的桶列表，保证图表在无请求的时间段也有基线。
 * key/label 都是「UTC+tz」墙钟时间，与 bucketExpression 的显式偏移修饰符
 * 必须在同一偏移下对齐——这是引用桶 Map 匹配的键，错位一格图表就全空。
 * 偏移是客户端上报的当前固定值，对实行夏令时的时区，历史日期的墙钟可能
 * 偏差 1 小时（中国不实行夏令时，主用户群不受影响）。
 */
export function buildBuckets(range, now = Date.now(), tzMinutes = 0) {
  const tz = normalizeTzMinutes(tzMinutes);
  const start = windowStart(range, now, tz);
  const wallStart = start.getTime() + tz * 60000;
  const buckets = [];
  if (range === '24h') {
    for (let i = 0; i < 24; i += 1) {
      const d = new Date(wallStart + i * 60 * 60 * 1000);
      buckets.push({
        key: tzHourKey(d),
        label: `${pad2(d.getUTCHours())}:00`,
      });
    }
    return buckets;
  }

  const days = range === '7d' ? 7 : 30;
  for (let i = 0; i < days; i += 1) {
    const d = new Date(wallStart + i * 24 * 60 * 60 * 1000);
    buckets.push({
      key: tzDateKey(d),
      label: `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    });
  }
  return buckets;
}

/**
 * SQLite 分桶表达式：用显式 '±HH:MM' 偏移修饰符替换 'localtime'，
 * 与容器 TZ / tzdata 彻底解耦。修饰符只由 clamp 过的整数拼出（数字、
 * 符号、冒号），不存在注入面。
 */
function bucketExpression(range, tzMinutes = 0) {
  const tz = normalizeTzMinutes(tzMinutes);
  const sign = tz < 0 ? '-' : '+';
  const abs = Math.abs(tz);
  const modifier = `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
  return range === '24h'
    ? `strftime('%Y-%m-%dT%H', created_at, '${modifier}')`
    : `strftime('%Y-%m-%d', created_at, '${modifier}')`;
}

export function getTrafficStats({ range: rawRange = '24h', now = Date.now(), tzMinutes = 0 } = {}) {
  const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
  const tz = normalizeTzMinutes(tzMinutes);
  const buckets = buildBuckets(range, now, tz);
  // 总量与图表使用同一个窗口，避免边界上的请求只计入总量却不显示在图表里。
  const since = windowStart(range, now, tz).toISOString();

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

  const bucketExpr = bucketExpression(range, tz);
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

  /*
   * AI 消耗聚合（1.13.0）：与图表同一时间窗口、同一时区口径（since 已由
   * windowStart(range, now, tz) 算出）。count_tokens 计入 requests，并单独
   * 给 countRequests 计数（用 path 尾段识别，detail JSON 不参与 SQL）。
   * token SUM 排除 count_tokens 行：它是免费计数接口且被 Claude Code 高频
   * 调用，其 input_tokens 是"被计数的输入"而非实际消耗，并入会虚增总量。
   * first_byte_ms=0 表示未采集到（老数据或上游无响应），不计入平均值。
   */
  const aiTotals = db
    .prepare(
      `SELECT
         COUNT(*) AS requests,
         COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN input_tokens ELSE 0 END), 0) AS input_tokens,
         COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN output_tokens ELSE 0 END), 0) AS output_tokens,
         COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests,
         COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
         COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
         COALESCE(SUM(CASE WHEN path LIKE '%/count\\_tokens' ESCAPE '\\' THEN 1 ELSE 0 END), 0) AS count_requests
       FROM access_logs
       WHERE created_at >= ? AND kind = 'ai'`
    )
    .get(since);
  const aiModels = db
    .prepare(
      `SELECT model,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN input_tokens ELSE 0 END), 0) AS input_tokens,
              COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN output_tokens ELSE 0 END), 0) AS output_tokens,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests
         FROM access_logs
        WHERE created_at >= ? AND kind = 'ai'
        GROUP BY model
        ORDER BY requests DESC, model
        LIMIT 12`
    )
    .all(since)
    .map((row) => ({
      model: row.model || '',
      requests: Number(row.requests) || 0,
      inputTokens: Number(row.input_tokens) || 0,
      outputTokens: Number(row.output_tokens) || 0,
      errors: Number(row.errors) || 0,
      avgFirstByteMs: Math.round(Number(row.avg_first_byte_ms) || 0),
      streamRequests: Number(row.stream_requests) || 0,
    }));
  const aiRequests = Number(aiTotals?.requests) || 0;
  const aiStreamRequests = Number(aiTotals?.stream_requests) || 0;
  const ai = {
    requests: aiRequests,
    countRequests: Number(aiTotals?.count_requests) || 0,
    errors: Number(aiTotals?.errors) || 0,
    tokens: {
      input: Number(aiTotals?.input_tokens) || 0,
      output: Number(aiTotals?.output_tokens) || 0,
    },
    streamRequests: aiStreamRequests,
    streamRatio: aiRequests ? aiStreamRequests / aiRequests : 0,
    avgFirstByteMs: Math.round(Number(aiTotals?.avg_first_byte_ms) || 0),
    models: aiModels,
  };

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
    ai,
  };
}

function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
}

function accessFilters({ range, kind, status, q, model, stream, now }) {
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
  // 模型过滤：精确匹配，只对 kind=ai 的日志有实际意义（其余类型 model=''）。
  const normalizedModel = String(model || '').trim().slice(0, 120);
  if (normalizedModel) {
    clauses.push('model = ?');
    params.push(normalizedModel);
  }
  // 「只看流式」开关：仅接受真值形态，其余（''、'0'、非法值）不加条件。
  if (stream === true || stream === 1 || stream === '1') {
    clauses.push('is_stream = 1');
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
  model = '',
  stream = '',
  now = Date.now(),
} = {}) {
  const filters = accessFilters({ range, kind, status, q, model, stream, now });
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
              variant, method, path, status, bytes, duration_ms, ip, user_agent,
              model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
              detail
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
      // 1.13.0 AI 消耗指标列；历史行是默认值（model=''、tokens=0）。
      model: row.model || '',
      upstreamModel: row.upstream_model || '',
      inputTokens: Number(row.input_tokens) || 0,
      outputTokens: Number(row.output_tokens) || 0,
      isStream: Number(row.is_stream) === 1,
      firstByteMs: Number(row.first_byte_ms) || 0,
      detail: parseDetail(row.detail),
    }));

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
  // 访问日志保留期可在设置页调整（7-365 天，默认 90）；操作日志固定 365 天。
  const accessDays = readLogRetentionDays();
  const accessCutoff = new Date(now - accessDays * 24 * 60 * 60 * 1000).toISOString();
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
