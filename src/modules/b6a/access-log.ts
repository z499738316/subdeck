/*
 * B6a 3.0 访问日志 sink：Fastify access-log 记录 → access_logs。
 * 只写登记字段；路径已由 access-log 脱敏（去 query/控制字符），variant 再截断。
 */
import { normalizeTargetId, safeDetail } from '../../infra/access-log-detail.js';
import {
  createBoundedLogQueue,
  createTransactionBatchWriter,
} from '../../infra/bounded-log-queue.js';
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

/** 17 列匿名参数（顺序即 INSERT 契约；SQLOutputValue 与 run 的匿名参数同域）。 */
type AccessLogParams = SqlValue[];

/** 带 lifecycle 的访问日志 sink：请求回调只入队；flush/dispose 供关闭链调用。 */
export type AccessLogSinkWithLifecycle = ((record: AccessLogRecord) => void) & {
  flush(): void;
  dispose(): void;
};

/** 入队前完成清洗与截断：队列里保存的是最终落库参数（内存有界）。 */
function buildInsertParams(record: AccessLogRecord): AccessLogParams {
  const context = record.context || {};
  return [
    String(record.createdAt ?? ''),
    clean(context.kind || 'http', 32),
    clean(context.targetType || 'public', 32),
    // 仅真实正整数写数值；null/空串/布尔/非整数一律 NULL（读方以 NULL 表示未归属）。
    normalizeTargetId(context.targetId),
    clean(context.targetName || '', 200),
    clean(context.slug || '', 200),
    sanitizeAccessVariant(context.variant, { maxLength: 80 }),
    clean(record.method, 16),
    // path 已由钩子层脱敏；此处只做类型归一，避免单条坏记录拖垮整批。
    typeof record.path === 'string' ? record.path : String(record.path ?? ''),
    Number(record.status) || 0,
    Number(record.bytes) || 0,
    Math.max(0, Math.round(Number(record.durationMs) || 0)),
    clean(record.ip, 64),
    clean(record.userAgent, 300),
    safeDetail(context.detail || {}),
    Math.max(0, Math.round(Number(record.firstByteMs) || 0)),
    clean(record.requestId, 100),
  ];
}

export function createAccessLogSink(db: PlatformDatabase): AccessLogSinkWithLifecycle {
  const log = moduleLogger(LOG_MODULE);
  // 每批一次事务；写失败（含 BEGIN/COMMIT）整批丢弃、回滚不留半批，并丢弃缓存的 statement。
  const writeBatch = createTransactionBatchWriter<AccessLogParams>({
    db,
    sql: ACCESS_LOG_INSERT_SQL,
    paramsOf: (params) => params,
    onFailure: (fields) => log.warn('访问日志写入失败', fields),
  });
  const queue = createBoundedLogQueue<AccessLogParams>({
    writeBatch,
    onDrop: (dropped) => log.warn('访问日志队列已满，丢弃记录', { dropped }),
    onDiscard: (dropped) => log.warn('访问日志写失败后丢弃剩余批次记录', { dropped }),
  });
  const sink = (record: AccessLogRecord) => {
    queue.enqueue(buildInsertParams(record));
  };
  return Object.assign(sink, {
    flush: () => queue.flush(),
    dispose: () => queue.dispose(),
  });
}
