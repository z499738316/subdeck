import { db } from './db.js';
import { resolveClientIp } from './infra/client-ip.js';
import { readLogRetentionDays } from './settings.js';
import { errText, moduleLogger } from './infra/logger.js';
import {
  finalizeLogContext,
  nonNegInt,
  parseDetail,
  safeDetail,
  truncate,
} from './infra/access-log-detail.js';
import {
  TRAFFIC_RANGES,
  bucketExpression,
  buildBuckets,
  normalizeRange,
  normalizeTzMinutes,
  windowStart,
} from './modules/logs/traffic-stats/window.js';
import { computeTrafficStats } from './modules/logs/traffic-stats/index.js';

export { TRAFFIC_RANGES, buildBuckets };

/*
 * 访问日志 / 操作日志 / 流量统计。
 *
 * 访问日志只由公开内容路由写入：订阅、规则、TVBox、书源、AI 网关。
 * 工作台 API、静态资源与登录后的管理请求不进入访问日志，避免把管理员操作
 * 混进公开流量。查询串不落库，因此公开链接的 token 不会出现在日志里。
 *
 * 访问日志采用异步批量落库（1.13.1）：recordAccessLog 只做字段归一化并入队，
 * SQLite 写入由 setImmediate 在下一轮事件循环里按批（最多 200 条 / 一个事务）
 * 提交，响应的 finish/close 回调不再直接做磁盘 I/O，公开请求（尤其是 AI 网关
 * 高频流式请求）的主流程不被日志拖慢。队列有上限，溢出时丢弃并计数——日志是
 * 尽力而为的数据，宁可丢日志也不能拖垮请求。读接口（统计、列表、清理）在查询
 * 前会先 flush，保证写入后立即可读；进程退出时由 server.js 调 flushAccessLogs()
 * 兜底。node:sqlite 仍是同步 API，这里的目标是把写入移出请求生命周期并合并
 * 提交，而不是多线程写库。
 *
 * 操作日志（audit）保持同步写入：频率低，且登录、改配置等安全事件更看重立即
 * 持久化，不占用公开请求的热路径。
 */

/*
 * ACCESS_RETENTION_DAYS 现在是「默认」保留天数：实际清理由设置页
 * log_retention_days（7-365，settings.js readLogRetentionDays）驱动，
 * 未设置/非法回落 90。操作日志固定 365 天不可调。
 */
export const ACCESS_RETENTION_DAYS = 90;
export const AUDIT_RETENTION_DAYS = 365;
export const ACCESS_LOG_RANGES = ['24h', '7d', '30d', '90d'];
export const AUDIT_RANGES = ['7d', '30d', '90d', 'all'];
export const ACCESS_KINDS = [
  'subscription',
  'rules',
  'replacerule',
  'tocrule',
  'tvbox',
  'booksource',
  'raw',
  'ai',
  'family',
];

const RANGE_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

function targetId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/* -------------------------- 访问日志异步写入队列 -------------------------- */

const ACCESS_QUEUE_LIMIT = 10000;
const ACCESS_FLUSH_BATCH = 200;

const accessQueue = [];
let accessFlushScheduled = false;
let accessInsertStmt = null;
let accessDropped = 0;

function accessInsertStatement() {
  if (!accessInsertStmt) {
    accessInsertStmt = db.prepare(
      `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant,
         method, path, status, bytes, duration_ms, ip, user_agent,
         model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
         detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
  }
  return accessInsertStmt;
}

function scheduleAccessFlush() {
  if (accessFlushScheduled) return;
  accessFlushScheduled = true;
  // setImmediate：本轮 I/O 处理完之后再写库，不占用当前请求的回调栈。
  setImmediate(() => {
    accessFlushScheduled = false;
    flushAccessLogs({ limit: ACCESS_FLUSH_BATCH });
  });
}

/**
 * 立即把队列里的访问日志写入数据库，返回实际写入条数。
 * - 默认（limit=Infinity）清空队列，供读接口与进程退出前使用；
 * - 异步 flush 传 limit，避免一次在事件循环里停留过久，剩余的下一次继续。
 * 整批放在一个事务里提交；写失败时回滚并丢弃该批（不重排队，避免坏数据
 * 造成无限重试），只打印错误——日志失败不能影响业务。
 */
// 只写 stdout，不写库，避免日志写失败递归；只记条数与去 URL 的错误信息
const LOG_MODULE = 'logs';
const logsLogger = moduleLogger(LOG_MODULE);
export function flushAccessLogs({ limit = Infinity, logger = logsLogger } = {}) {
  if (!accessQueue.length) return 0;
  const count = Math.max(1, Math.min(accessQueue.length, limit));
  const batch = accessQueue.splice(0, count);
  let written = 0;
  try {
    db.exec('BEGIN');
    for (const row of batch) {
      accessInsertStatement().run(...row);
      written += 1;
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务可能已被 SQLite 自动回滚 */
    }
    moduleLogger(LOG_MODULE, logger).error('写入访问日志失败，已丢弃本批', {
      dropped: batch.length,
      error: errText(err),
    });
    written = 0;
  }
  if (accessQueue.length) scheduleAccessFlush();
  return written;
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
  if (accessQueue.length >= ACCESS_QUEUE_LIMIT) {
    accessDropped += 1;
    // 只在第一次和每 1000 条时提示，避免刷屏。
    if (accessDropped === 1 || accessDropped % 1000 === 0) {
      logsLogger.error('访问日志队列已满', { limit: ACCESS_QUEUE_LIMIT, dropped: accessDropped });
    }
    return;
  }
  // 入队前完成归一化与截断，队列里只留最终要写库的原始值。
  accessQueue.push([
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
    safeDetail(detail),
  ]);
  scheduleAccessFlush();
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
} = {}, { logger = logsLogger } = {}) {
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
    moduleLogger(LOG_MODULE, logger).error('写入操作日志失败', {
      action: truncate(action, 60),
      error: errText(err),
    });
  }
}

function accessIp(req) {
  return resolveClientIp(req);
}

/**
 * 访问日志路径脱敏：去掉 query、解码百分号编码、去掉尾斜杠，并把视频签名 ID
 * 替换为占位符。签名 ID 的 payload 可被 base64url 解码出 resourceId/upstreamId，
 * 不应当出现在应用日志里；解码后再匹配可覆盖 `%2E` 编码绕过。
 */
function sanitizeAccessPath(url) {
  let pathname = String(url || '').split('?')[0];
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    /* 非法编码保持原样；路由本身也会拒绝 */
  }
  pathname = pathname.replace(/\/+$/, '') || '/';
  // 解码可能引入控制字符（%0A/%0D/%00），先剥离再脱敏，避免日志伪造。
  pathname = pathname.replace(/[\u0000-\u001f\u007f]/g, ''); // eslint-disable-line no-control-regex -- 有意剥离 C0 控制字符和 DEL，防日志伪造
  return pathname.replace(
    /\/v1\/videos\/sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}(?=\/content(?:\/|$)|$)/g,
    '/v1/videos/[signed]'
  );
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
    // 仅 AI 网关合成的 499 行补阶段上下文；其余行保持原字段不变。
    const rowContext = finalizeLogContext(context, {
      status,
      lifecycle: state.lifecycle,
      clientStarted: res.headersSent === true || bytes > 0,
    });
    recordAccessLog({
      ...rowContext,
      createdAt,
      method: req.method || '',
      path: sanitizeAccessPath(req.url),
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

/**
 * AI 网关注册请求生命周期快照（仅用于 499 排障上下文）；未 trackAccess 时忽略。
 */
export function setAccessLifecycle(res, lifecycle) {
  const state = res._accessTrack;
  if (!state) return;
  state.lifecycle = lifecycle;
}

function sinceFor(range, now) {
  const ms = RANGE_MS[range];
  return ms ? new Date(now - ms).toISOString() : null;
}

/*
 * AI 模型可用性口径（资源卡片的「可用性」面板）：
 * - 成功：2xx 且无流式中途 error 帧；
 * - 失败（计入分母）：>=500 / 429 / 上游 400·422（detail.error 存在；
 *   本地校验 400 不带该键）/ 流式中途 error 帧（detail.stream_error=true，
 *   与状态码无关——流式响应头 200 之后再出错同样计失败）；
 * - 其余（本地 4xx、401/403/404、499 断开、status=0）反映客户端行为，
 *   不计入分母。
 * detail 为 TEXT NOT NULL DEFAULT '{}'，json_valid 守卫历史脏值。
 */
const AI_OK_EXPR = `(status >= 200 AND status < 300 AND COALESCE(CASE WHEN json_valid(detail) THEN json_extract(detail, '$.stream_error') END, 0) = 0)`;
const AI_FAIL_EXPR = `(status >= 500 OR status = 429
      OR (status IN (400, 422) AND json_valid(detail) AND json_extract(detail, '$.error') IS NOT NULL)
      OR (json_valid(detail) AND COALESCE(json_extract(detail, '$.stream_error'), 0) = 1))`;

/* 流量统计实现见 modules/logs/traffic-stats/；这里只负责先落库再计算，保持原导出签名。 */
export function getTrafficStats({ range: rawRange = '24h', now = Date.now(), tzMinutes = 0 } = {}) {
  // 查询前先落库，保证刚完成的请求在统计里立即可见。
  flushAccessLogs();
  return computeTrafficStats({ range: rawRange, now, tzMinutes });
}

function availabilityOf(ok, fail) {
  const attempted = ok + fail;
  return {
    ok,
    fail,
    attempted,
    availability: attempted ? ok / attempted : null,
  };
}

function availabilityTotalsRow(row) {
  const ok = Number(row?.ok) || 0;
  const fail = Number(row?.fail) || 0;
  return {
    requests: Number(row?.requests) || 0,
    ...availabilityOf(ok, fail),
    avgFirstByteMs: Math.round(Number(row?.avg_first_byte_ms) || 0),
    avgDurationMs: Math.round(Number(row?.avg_duration_ms) || 0),
    latencySamples: Number(row?.latency_samples) || 0,
    lastSeenAt: row?.last_seen_at || null,
  };
}

/**
 * 单个 AI 模型资源的可用性（1.13.2）：资源卡片「可用性」按钮使用。
 *
 * 归属规则（按优先级）：
 * 1. detail.resource_id —— 1.13.2 起新写入的稳定资源 ID；
 * 2. detail.resource_slug —— 同版本的稳定 slug；
 * 3. detail.upstream_resource + model —— 1.13.0/1.13.1 的历史行（当时只记了
 *    资源名称和映射后模型名）。名称可能被改过，因此只作为兼容回退，并且要求
 *    模型名同时匹配，避免不同资源使用同名模型时把数据混在一起。
 *
 * current 固定取最近 1 小时（与所选历史窗口无关），用于卡片上的「当前可用性
 * 和延迟」；buckets/totals 跟随 range（24h/7d/30d），供历史趋势图使用。
 */
export function getResourceAvailability({
  resource,
  range: rawRange = '24h',
  now = Date.now(),
  tzMinutes = 0,
} = {}) {
  flushAccessLogs();
  const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
  const tz = normalizeTzMinutes(tzMinutes);
  const buckets = buildBuckets(range, now, tz);
  const since = windowStart(range, now, tz).toISOString();
  const currentSince = new Date(now - 60 * 60 * 1000).toISOString();

  const clauses = [];
  const params = [];
  const id = Number(resource?.id);
  if (Number.isInteger(id) && id > 0) {
    clauses.push(`(json_valid(detail) AND json_extract(detail, '$.resource_id') = ?)`);
    params.push(id);
  }
  const slug = String(resource?.slug || '').trim();
  if (slug) {
    // slug 只兜底没有 resource_id 的行：同一条日志一旦带 ID，就以 ID 为准，
    // 避免资源改名/改 slug 或旧数据复用 slug 时串到另一个资源。
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL AND json_extract(detail, '$.resource_slug') = ?)`
    );
    params.push(slug);
  }
  const name = String(resource?.name || '').trim();
  const model = String(resource?.ai?.model || '').trim();
  if (name && model) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL
        AND COALESCE(json_extract(detail, '$.resource_slug'), '') = ''
        AND json_extract(detail, '$.upstream_resource') = ? AND model = ?)`
    );
    params.push(name, model);
  }
  const attribution = clauses.length ? `(${clauses.join(' OR ')})` : '0';

  const totalsSql = `
      SELECT COUNT(*) AS requests,
             COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
             COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
             COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
             COALESCE(AVG(CASE WHEN duration_ms > 0 THEN duration_ms END), 0) AS avg_duration_ms,
             COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples,
             MAX(created_at) AS last_seen_at
        FROM access_logs
       WHERE kind = 'ai' AND created_at >= ? AND ${attribution}`;
  const totals = availabilityTotalsRow(
    db.prepare(totalsSql).get(since, ...params)
  );
  const current = availabilityTotalsRow(
    db.prepare(totalsSql).get(currentSince, ...params)
  );

  // 逐桶可用率与延迟。attempted=0 的桶 availability 为 null，前端折线在此处断开。
  const bucketExpr = bucketExpression(range, tz);
  const rows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
              COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND ${attribution}
        GROUP BY bucket`
    )
    .all(since, ...params);
  const byBucket = new Map(rows.map((row) => [row.bucket, row]));
  const series = buckets.map((bucket) => {
    const row = byBucket.get(bucket.key);
    const ok = Number(row?.ok) || 0;
    const fail = Number(row?.fail) || 0;
    return {
      bucket: bucket.key,
      label: bucket.label,
      requests: Number(row?.requests) || 0,
      ...availabilityOf(ok, fail),
      avgFirstByteMs: Math.round(Number(row?.avg_first_byte_ms) || 0),
      latencySamples: Number(row?.latency_samples) || 0,
    };
  });

  return {
    resourceId: Number.isInteger(id) && id > 0 ? id : null,
    resourceName: name,
    model,
    range,
    since,
    labels: buckets.map((bucket) => bucket.label),
    buckets: series,
    current,
    totals,
  };
}

function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
}

function accessFilters({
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
}) {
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
  /*
   * 渠道过滤（1.26.0）：与 AI 消耗分组的归属优先级一致。
   * resource_id / resource_slug / 历史名称三者只取一个生效；历史名称只在
   * 没有稳定 ID/slug 的行上匹配，避免把已绑定资源的记录重复算到历史渠道。
   */
  const wantedId = Number(resourceId);
  const slug = String(resourceSlug || '').trim().slice(0, 200);
  const channelName = String(channel || '').trim().slice(0, 200);
  if (Number.isInteger(wantedId) && wantedId > 0) {
    const resource = db
      .prepare(`SELECT slug FROM resources WHERE id = ? AND kind = 'ai_model'`)
      .get(wantedId);
    if (resource?.slug) {
      // 同一渠道的历史行可能只写了 slug：按 ID 筛选时一并命中。
      clauses.push(
        `(json_valid(detail) AND (
           json_extract(detail, '$.resource_id') = ?
           OR (json_extract(detail, '$.resource_id') IS NULL
               AND json_extract(detail, '$.resource_slug') = ?)
         ))`
      );
      params.push(wantedId, String(resource.slug));
    } else {
      clauses.push(`(json_valid(detail) AND json_extract(detail, '$.resource_id') = ?)`);
      params.push(wantedId);
    }
  } else if (slug) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL
        AND json_extract(detail, '$.resource_slug') = ?)`
    );
    params.push(slug);
  } else if (channelName === '__none__') {
    // 与消耗统计同一归属口径：只有无法解析到当前资源、且没有历史名称的行
    // 才算「未记录渠道」；已删除资源但保留历史名称的行仍归历史渠道。
    clauses.push(
      `NOT (json_valid(detail) AND (
         EXISTS (
           SELECT 1 FROM resources r
            WHERE r.kind = 'ai_model'
              AND r.id = json_extract(detail, '$.resource_id')
         )
         OR (json_extract(detail, '$.resource_id') IS NULL AND EXISTS (
           SELECT 1 FROM resources r
            WHERE r.kind = 'ai_model'
              AND r.slug = json_extract(detail, '$.resource_slug')
         ))
         OR COALESCE(json_extract(detail, '$.upstream_resource'), '') <> ''
         OR COALESCE(json_extract(detail, '$.modelName'), '') <> ''
       ))`
    );
  } else if (channelName) {
    clauses.push(
      `(json_valid(detail)
        AND NOT EXISTS (
          SELECT 1 FROM resources r
           WHERE r.kind = 'ai_model'
             AND r.id = json_extract(detail, '$.resource_id')
        )
        AND NOT (
          json_extract(detail, '$.resource_id') IS NULL AND EXISTS (
            SELECT 1 FROM resources r
             WHERE r.kind = 'ai_model'
               AND r.slug = json_extract(detail, '$.resource_slug')
          )
        )
        AND (json_extract(detail, '$.upstream_resource') = ?
             OR (COALESCE(json_extract(detail, '$.upstream_resource'), '') = ''
                 AND json_extract(detail, '$.modelName') = ?)))`
    );
    params.push(channelName, channelName);
  }
  if (status === 'error') clauses.push('status >= 400');
  else if (status === 'success') clauses.push('status < 400');
  const keyword = String(q || '').trim().slice(0, 100);
  if (keyword) {
    // detail 也参与搜索：AI 网关的请求 ID / 上游请求 ID 只存在 detail JSON 里，
    // 客户端报错后可以直接把 request-id 粘进搜索框反查对应日志行。
    clauses.push(
      `(target_name LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\'
        OR path LIKE ? ESCAPE '\\' OR variant LIKE ? ESCAPE '\\'
        OR detail LIKE ? ESCAPE '\\')`
    );
    const pattern = likePattern(keyword);
    params.push(pattern, pattern, pattern, pattern, pattern);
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
  resourceId = '',
  resourceSlug = '',
  channel = '',
  now = Date.now(),
} = {}) {
  // 分页查询前先落库：刚结束的请求要能出现在第一页。
  flushAccessLogs();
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
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM access_logs ${filters.where}`).get(...filters.params).n
  ) || 0;
  const totalPages = Math.ceil(total / size);
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const aiResources = db
    .prepare(`SELECT id, slug, name FROM resources WHERE kind = 'ai_model'`)
    .all();
  const resourceById = new Map(
    aiResources.map((row) => [Number(row.id), String(row.name || '').trim()])
  );
  const resourceBySlug = new Map(
    aiResources.map((row) => [String(row.slug || ''), String(row.name || '').trim()])
  );
  // 与 AI 消耗统计同一归属口径，供详情抽屉展示渠道名（不写进 model 列）。
  const channelNameOf = (detail) => {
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
      String(detail.upstream_resource || '').trim() ||
      String(detail.modelName || '').trim();
    return historical || '未记录渠道';
  };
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
    .map((row) => {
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
        channelName: row.kind === 'ai' ? channelNameOf(detail) : '',
        detail,
      };
    });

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
  // 先写掉队列里的记录再按保留期清理，避免旧时间戳的记录在清理后才落库。
  flushAccessLogs();
  // 访问日志保留期可在设置页调整（7-365 天，默认 90）；操作日志固定 365 天。
  const accessDays = readLogRetentionDays();
  const accessCutoff = new Date(now - accessDays * 24 * 60 * 60 * 1000).toISOString();
  const auditCutoff = new Date(now - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const access = db.prepare('DELETE FROM access_logs WHERE created_at < ?').run(accessCutoff).changes;
  const audit = db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(auditCutoff).changes;
  return { access: Number(access) || 0, audit: Number(audit) || 0 };
}

export function startLogRetention({ logger = logsLogger } = {}) {
  const removed = pruneLogs();
  if (removed.access || removed.audit) {
    moduleLogger(LOG_MODULE, logger).info('已清理过期日志', {
      access: removed.access,
      audit: removed.audit,
    });
  }
  const timer = setInterval(() => {
    try {
      pruneLogs();
    } catch (err) {
      moduleLogger(LOG_MODULE, logger).error('清理日志失败', { error: errText(err) });
    }
  }, 6 * 60 * 60 * 1000);
  timer.unref?.();
  return timer;
}
