import { db } from './db.js';
import { resolveClientIp } from './infra/client-ip.js';
import { readLogRetentionDays } from './settings.js';
import { errText, moduleLogger } from './infra/logger.js';
import { finalizeLogContext, nonNegInt, safeDetail, truncate } from './infra/access-log-detail.js';
import { TRAFFIC_RANGES, buildBuckets } from './modules/logs/traffic-stats/window.js';
import { computeTrafficStats } from './modules/logs/traffic-stats/index.js';
import { ACCESS_KINDS, ACCESS_LOG_RANGES } from './modules/logs/queries/filters.js';
import { queryAccessLogs } from './modules/logs/queries/access.js';
import { queryResourceAvailability } from './modules/logs/queries/availability.js';
import { AUDIT_RANGES, listAuditLogs } from './modules/logs/queries/audit.js';

export { TRAFFIC_RANGES, buildBuckets };
export { ACCESS_KINDS, ACCESS_LOG_RANGES, AUDIT_RANGES, listAuditLogs };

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
 * 本文件是写入域 + 门面（S4-11）：查询过滤域（访问日志过滤/列表、可用性统计、
 * 审计查询）在 src/modules/logs/queries/，流量统计在
 * src/modules/logs/traffic-stats/（S4-1）。读接口在门面先 flush 再转查询实现，
 * 保持「查询前先落库、写入后立即可读」的既有行为。
 */

/*
 * ACCESS_RETENTION_DAYS 现在是「默认」保留天数：实际清理由设置页
 * log_retention_days（7-365，settings.js readLogRetentionDays）驱动，
 * 未设置/非法回落 90。操作日志固定 365 天不可调。
 */
export const ACCESS_RETENTION_DAYS = 90;
export const AUDIT_RETENTION_DAYS = 365;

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

/* 流量统计实现见 modules/logs/traffic-stats/；这里只负责先落库再计算，保持原导出签名。 */
export function getTrafficStats({ range: rawRange = '24h', now = Date.now(), tzMinutes = 0 } = {}) {
  // 查询前先落库，保证刚完成的请求在统计里立即可见。
  flushAccessLogs();
  return computeTrafficStats({ range: rawRange, now, tzMinutes });
}


/* 查询实现在 modules/logs/queries/（S4-11）；这里只负责先落库再查询，保持原
 * 导出签名与「查询前先落库、写入后立即可读」的行为。 */
export function getResourceAvailability(options = {}) {
  flushAccessLogs();
  return queryResourceAvailability(options);
}

export function listAccessLogs(options = {}) {
  // 分页查询前先落库：刚结束的请求要能出现在第一页。
  flushAccessLogs();
  return queryAccessLogs(options);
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
