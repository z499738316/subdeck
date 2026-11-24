// 访问日志异步写入队列与操作日志（S6-6b-1 自 src/logs.js 搬入）。
// 队列/批事务/丢弃计数单例只在本文件出现一次。
import { db } from '../../../db.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { nonNegInt, safeDetail, truncate } from '../../../infra/access-log-detail.js';
import { LOG_MODULE, logsLogger } from './logger.js';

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
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

export function recordAuditLog(
  {
    createdAt = new Date().toISOString(),
    action,
    targetType = '',
    targetId: id,
    targetName = '',
    detail = {},
    username = '',
    ip = '',
    userAgent = '',
  } = {},
  { logger = logsLogger } = {},
) {
  if (!action) return;
  try {
    db.prepare(
      `INSERT INTO audit_logs
        (created_at, action, target_type, target_id, target_name, detail,
         username, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      createdAt,
      truncate(action, 60),
      truncate(targetType, 24),
      targetId(id),
      truncate(targetName, 200),
      safeDetail(detail),
      truncate(username, 64),
      truncate(ip, 80),
      truncate(userAgent, 300),
    );
  } catch (err) {
    moduleLogger(LOG_MODULE, logger).error('写入操作日志失败', {
      action: truncate(action, 60),
      error: errText(err),
    });
  }
}
