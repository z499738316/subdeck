/*
 * B6a 3.0 访问日志 sink：Fastify access-log 记录 → access_logs。
 * 只写登记字段；路径已由 access-log 脱敏（去 query/控制字符），variant 再截断。
 */
import { safeDetail } from '../../infra/access-log-detail.js';
import { moduleLogger } from '../../infra/logger.js';
import { sanitizeAccessVariant } from '../../shared/access-path.js';
import { redactPatTokens } from '../../shared/pat-redact.js';
import type { PlatformDatabase, SqlValue } from '../../types/db.js';

const LOG_MODULE = 'b6a-access-log';

interface AccessLogContext {
  [key: string]: unknown;
  kind?: unknown;
  targetType?: unknown;
  targetId?: unknown;
  targetName?: unknown;
  slug?: unknown;
  variant?: unknown;
  detail?: unknown;
}

interface AccessLogRecord {
  createdAt: SqlValue;
  method?: unknown;
  path: SqlValue;
  status?: unknown;
  bytes?: unknown;
  durationMs?: unknown;
  ip?: unknown;
  userAgent?: unknown;
  firstByteMs?: unknown;
  requestId?: unknown;
  context?: AccessLogContext | null;
}

/** catch 变量（unknown）的异常对象边界视图：只读取既有 name/code。 */
function errLike(err: unknown) {
  return err as { name?: unknown; code?: unknown } | null | undefined;
}

function clean(value: unknown, max = 200): string {
  const text = redactPatTokens(String(value ?? '')).replace(
    // eslint-disable-next-line no-control-regex -- 剥离 C0/DEL 防日志注入
    /[\u0000-\u001f\u007f]/g,
    '',
  );
  return text.slice(0, max);
}

const ACCESS_LOG_INSERT_SQL = `INSERT INTO access_logs
  (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
   status, bytes, duration_ms, ip, user_agent, detail, first_byte_ms, request_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export function createAccessLogSink(db: PlatformDatabase) {
  const log = moduleLogger(LOG_MODULE);
  let insert: ReturnType<PlatformDatabase['prepare']> | null = null;
  const statement = () => {
    if (!insert) insert = db.prepare(ACCESS_LOG_INSERT_SQL);
    return insert;
  };
  return (record: AccessLogRecord) => {
    const context = record.context || {};
    try {
      statement().run(
        record.createdAt,
        clean(context.kind || 'http', 32),
        clean(context.targetType || 'public', 32),
        Number.isInteger(Number(context.targetId)) ? Number(context.targetId) : null,
        clean(context.targetName || '', 200),
        clean(context.slug || '', 200),
        sanitizeAccessVariant(context.variant, { maxLength: 80 }),
        clean(record.method, 16),
        record.path,
        Number(record.status) || 0,
        Number(record.bytes) || 0,
        Math.max(0, Math.round(Number(record.durationMs) || 0)),
        clean(record.ip, 64),
        clean(record.userAgent, 300),
        safeDetail(context.detail || {}),
        Math.max(0, Math.round(Number(record.firstByteMs) || 0)),
        clean(record.requestId, 100),
      );
    } catch (err) {
      // 连接关闭/锁/表不可写后丢弃缓存，下次写入重新 prepare；告警只保留 name/code。
      insert = null;
      const error = errLike(err);
      log.warn('访问日志写入失败', { name: error?.name, code: error?.code });
    }
  };
}
