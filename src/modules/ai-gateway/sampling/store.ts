/*
 * AI 请求采样仓储（4.11.0）：只写/读 ai_request_samples，不触碰 access_logs、
 * ai_usage_counters、audit_logs、notification_deliveries。
 *
 * 写入与清理使用独立连接 + 短 busy_timeout（默认 100ms），并在同一事务内按北京时间
 * 自然小时计数，保证并发与重启都不突破每小时上限；总量超过 20,000 时同一事务
 * 内按最旧优先删除。任何失败都直接抛出，由采样服务吞掉（只丢样本）。
 * 清理（S-03）也走该短超时连接：与自动备份 VACUUM INTO 等长读/写事务重叠时
 * 最多等待 100ms 即放弃，由下一轮每小时任务继续，不阻塞事件循环。
 * 读取一律参数化 SQL；request_id 精确匹配；排序固定；分页有上限。
 */
import path from 'node:path';
import { openPlatformDatabase } from '../../../platform/database-file.js';
import type { PlatformDatabase, SqlRow, SqlValue } from '../../../types/db.js';

const COLUMNS = [
  'created_at',
  'request_id',
  'aggregate_id',
  'aggregate_name',
  'resource_id',
  'resource_name',
  'client_model',
  'upstream_model',
  'protocol',
  'endpoint_type',
  'is_stream',
  'candidate_index',
  'attempts',
  'upstream_status',
  'client_status',
  'response_type',
  'usage_source',
  'first_byte_ms',
  'duration_ms',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'message_count',
  'has_system',
  'tool_count',
  'max_tokens',
  'stop_reason',
  'error_category',
  'upstream_error_status',
  'stream_error',
  'abort_stage',
];

const INSERT_SQL = `INSERT INTO ai_request_samples (${COLUMNS.join(', ')})
  VALUES (${COLUMNS.map(() => '?').join(', ')})`;

const SELECT_COLUMNS = `id, ${COLUMNS.join(', ')}`;

const RANGE_HOURS: Readonly<Record<string, number>> = { '1h': 1, '6h': 6, '24h': 24, '72h': 72 };

/** 落库行形状：与 record.buildSampleRecord 返回的 32 列一致。 */
interface SampleRecordRow {
  createdAt: string;
  [column: string]: string | number;
}

/** 写入上限（now 由采样服务每次请求提供；缺省时保持原 NaN 失败路径）。 */
interface InsertLimits {
  maxPerHour: number;
  maxTotal: number;
  now?: number;
}

interface ResolvedInsertLimits {
  maxPerHour: number;
  maxTotal: number;
  now: number;
}

interface ListOptions {
  now?: number;
  retentionHours?: number;
  maxTotal?: number;
}

/** 管理端列表查询读取视图：来自外部 query，字段保持宽松读取。 */
interface SampleListQueryView {
  range?: string;
  aggregate?: unknown;
  model?: unknown;
  errorCategory?: unknown;
  result?: unknown;
  q?: unknown;
  pageSize?: unknown;
  page?: unknown;
}

/** 仓储日志 seam：只使用 warn，且允许缺省。 */
interface StoreLogger {
  warn?: (message?: unknown, context?: unknown) => void;
}

interface SampleStoreOptions {
  db?: PlatformDatabase;
  dataDir?: string;
  logger?: StoreLogger | null;
  busyTimeoutMs?: number;
}

interface WriteConnectionOptions {
  db: PlatformDatabase;
  dataDir: string;
  logger: StoreLogger | null;
  busyTimeoutMs: number;
}

/** 异常对象边界：只读取 name/code，不展开 message/stack。 */
function errorMeta(err: unknown): { name?: unknown; code?: unknown } {
  return err && typeof err === 'object' ? (err as { name?: unknown; code?: unknown }) : {};
}

function toCamel(column: string) {
  return column.replace(/_([a-z])/g, (_: string, letter: string) => letter.toUpperCase());
}

function rowToView(row: SqlRow) {
  return {
    id: Number(row.id),
    createdAt: row.created_at,
    requestId: row.request_id,
    aggregateId: Number(row.aggregate_id),
    aggregateName: row.aggregate_name,
    resourceId: Number(row.resource_id),
    resourceName: row.resource_name,
    clientModel: row.client_model,
    upstreamModel: row.upstream_model,
    protocol: row.protocol,
    endpointType: row.endpoint_type,
    isStream: Boolean(row.is_stream),
    candidateIndex: Number(row.candidate_index),
    attempts: Number(row.attempts),
    upstreamStatus: Number(row.upstream_status),
    clientStatus: Number(row.client_status),
    responseType: row.response_type,
    usageSource: row.usage_source,
    firstByteMs: Number(row.first_byte_ms),
    durationMs: Number(row.duration_ms),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cacheReadTokens: Number(row.cache_read_tokens),
    cacheWriteTokens: Number(row.cache_write_tokens),
    messageCount: Number(row.message_count),
    hasSystem: Boolean(row.has_system),
    toolCount: Number(row.tool_count),
    maxTokens: Number(row.max_tokens),
    stopReason: row.stop_reason,
    errorCategory: row.error_category,
    upstreamErrorStatus: Number(row.upstream_error_status),
    streamError: Boolean(row.stream_error),
    abortStage: row.abort_stage,
  };
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

/** 保留期下界：保留 createdAt >= cutoff（含边界），与清理删除 < cutoff 同一口径。 */
function retentionCutoffIso(now: number, retentionHours: number) {
  const hours = Number.isFinite(retentionHours) && retentionHours > 0 ? retentionHours : 24;
  return iso(now - hours * 3_600_000);
}

/** 北京时间自然小时窗口：[startIso, endIso)。 */
export function beijingHourWindow(now: number) {
  const offset = 8 * 60 * 60 * 1000;
  const start = Math.floor((now + offset) / 3_600_000) * 3_600_000 - offset;
  return { startIso: iso(start), endIso: iso(start + 3_600_000) };
}

function buildFilters(query: SampleListQueryView, now: number, retentionHours: number) {
  const where: string[] = ['created_at >= ?'];
  const params: SqlValue[] = [retentionCutoffIso(now, retentionHours)];
  const range = query.range;
  const hours = range ? RANGE_HOURS[range] : undefined;
  if (hours) {
    where.push('created_at >= ?');
    params.push(iso(now - hours * 3_600_000));
  }
  if (query.aggregate) {
    where.push('aggregate_name = ?');
    params.push(String(query.aggregate));
  }
  if (query.model) {
    where.push('client_model = ?');
    params.push(String(query.model));
  }
  if (query.errorCategory) {
    where.push('error_category = ?');
    params.push(String(query.errorCategory));
  }
  if (query.result === 'success') {
    where.push('client_status >= 200 AND client_status < 400');
  } else if (query.result === 'failed') {
    where.push('client_status >= 400 AND client_status <> 499');
  } else if (query.result === 'aborted') {
    where.push('client_status = 499');
  }
  if (query.q) {
    where.push('request_id = ?');
    params.push(String(query.q));
  }
  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

function trimOldest(conn: PlatformDatabase, keep: number) {
  return conn
    .prepare(
      `DELETE FROM ai_request_samples WHERE id IN (
         SELECT id FROM ai_request_samples ORDER BY created_at ASC, id ASC LIMIT ?
       )`,
    )
    .run(keep).changes;
}

function openWriteConnection({ db, dataDir, logger, busyTimeoutMs }: WriteConnectionOptions) {
  let writeDb: PlatformDatabase | null = null;
  let opened: boolean = false;
  return {
    get(): PlatformDatabase | null {
      if (writeDb) return writeDb;
      if (!dataDir) {
        writeDb = db;
        return writeDb;
      }
      try {
        writeDb = openPlatformDatabase(path.join(dataDir, 'subdeck.db'), { busyTimeoutMs }).db;
        opened = true;
        return writeDb;
      } catch (err) {
        const meta = errorMeta(err);
        logger?.warn?.('采样写入连接打开失败，样本丢弃', { name: meta.name, code: meta.code });
        return null;
      }
    },
    dispose() {
      if (opened && writeDb) {
        try {
          writeDb.close();
        } catch {
          /* 关闭失败不影响进程 */
        }
      }
      writeDb = null;
      opened = false;
    },
  };
}

/** 单条插入：每小时上限与总量上限在同一写事务内判定。 */
function insertRecord(
  conn: PlatformDatabase,
  record: SampleRecordRow,
  { maxPerHour, maxTotal, now }: ResolvedInsertLimits,
): { inserted: boolean; dropped?: string } {
  // 小时窗口以样本自身的 created_at 为准：跨整点的在途请求不能被计入上一小时，
  // 否则可能在新小时已达上限时再插入一条（超过每小时上限）。
  const createdAtMs = Date.parse(record.createdAt);
  const { startIso, endIso } = beijingHourWindow(Number.isFinite(createdAtMs) ? createdAtMs : now);
  conn.exec('BEGIN IMMEDIATE');
  try {
    // 边界：COUNT 聚合行恒存在；保留原 `.n` 属性读取语义。
    const hourCount = Number(
      (
        conn
          .prepare(
            'SELECT COUNT(*) AS n FROM ai_request_samples WHERE created_at >= ? AND created_at < ?',
          )
          .get(startIso, endIso) as SqlRow
      ).n,
    );
    if (hourCount >= maxPerHour) {
      conn.exec('ROLLBACK');
      return { inserted: false, dropped: 'hour_limit' };
    }
    const total = Number(
      (conn.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get() as SqlRow).n,
    );
    if (total >= maxTotal) trimOldest(conn, total - maxTotal + 1);
    conn.prepare(INSERT_SQL).run(...COLUMNS.map((column) => record[toCamel(column)] ?? 0));
    conn.exec('COMMIT');
    return { inserted: true };
  } catch (err) {
    try {
      conn.exec('ROLLBACK');
    } catch {
      /* 事务已结束 */
    }
    throw err;
  }
}

function listSamples(
  db: PlatformDatabase,
  query: unknown,
  { now, retentionHours, maxTotal }: { now: number; retentionHours: number; maxTotal: number },
) {
  // 边界：管理端 query 来自外部 JSON（已由 schema 校验）；保持原属性读取语义。
  const view = query as SampleListQueryView;
  const cutoff = retentionCutoffIso(now, retentionHours);
  const { clause, params } = buildFilters(view, now, retentionHours);
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(view.pageSize) || 50)));
  const total = Number(
    (db.prepare(`SELECT COUNT(*) AS n FROM ai_request_samples ${clause}`).get(...params) as SqlRow)
      .n,
  );
  const page = Math.max(1, Math.floor(Number(view.page) || 1));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rows = db
    .prepare(
      `SELECT ${SELECT_COLUMNS} FROM ai_request_samples ${clause}
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize);
  const aggregates = db
    .prepare(
      `SELECT DISTINCT aggregate_name AS name FROM ai_request_samples
       WHERE created_at >= ? AND aggregate_name <> '' ORDER BY aggregate_name ASC LIMIT 100`,
    )
    .all(cutoff)
    .map((row) => row.name);
  const models = db
    .prepare(
      `SELECT DISTINCT client_model AS name FROM ai_request_samples
       WHERE created_at >= ? AND client_model <> '' ORDER BY client_model ASC LIMIT 100`,
    )
    .all(cutoff)
    .map((row) => row.name);
  // 边界：COUNT/MIN 聚合行恒存在；保留原 `.total`/`.earliest` 读取语义。
  const summary = db
    .prepare(
      'SELECT COUNT(*) AS total, MIN(created_at) AS earliest FROM ai_request_samples WHERE created_at >= ?',
    )
    .get(cutoff) as SqlRow;
  return {
    items: rows.map(rowToView),
    pagination: { page, pageSize, total, totalPages, hasMore: page < totalPages },
    meta: {
      total: Number(summary.total) || 0,
      earliest: summary.earliest || '',
      retentionHours,
      maxTotal,
      facets: { aggregates, models },
    },
  };
}

function deleteExpiredRows(
  db: PlatformDatabase,
  { now, retentionHours, maxTotal }: { now: number; retentionHours: number; maxTotal: number },
) {
  const cutoff = retentionCutoffIso(now, retentionHours);
  let deleted: number = Number(
    db.prepare('DELETE FROM ai_request_samples WHERE created_at < ?').run(cutoff).changes,
  );
  const total =
    Number((db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get() as SqlRow).n) || 0;
  if (total > maxTotal) deleted += Number(trimOldest(db, total - maxTotal));
  return deleted;
}

export function createSampleStore({
  db,
  dataDir = '',
  logger = null,
  busyTimeoutMs = 100,
}: SampleStoreOptions = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('采样仓储需要数据库连接');
  // 别名：通过校验后连接类型收窄为 PlatformDatabase；运行期同一连接对象。
  const database: PlatformDatabase = db;
  const writer = openWriteConnection({ db: database, dataDir, logger, busyTimeoutMs });

  return {
    insert(record: SampleRecordRow, limits: InsertLimits) {
      const conn = writer.get();
      if (!conn) return { inserted: false, dropped: 'unavailable' };
      return insertRecord(conn, record, limits as ResolvedInsertLimits);
    },
    list(query: unknown = {}, options: ListOptions = {}) {
      return listSamples(database, query, {
        now: options.now ?? Date.now(),
        retentionHours: options.retentionHours ?? 24,
        maxTotal: options.maxTotal ?? 20_000,
      });
    },
    get(id: unknown, options: ListOptions = {}) {
      const numeric = Number(id);
      if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
      const cutoff = retentionCutoffIso(options.now ?? Date.now(), options.retentionHours ?? 24);
      const row = database
        .prepare(
          `SELECT ${SELECT_COLUMNS} FROM ai_request_samples WHERE id = ? AND created_at >= ?`,
        )
        .get(numeric, cutoff);
      return row ? rowToView(row) : null;
    },
    clear() {
      return Number(database.prepare('DELETE FROM ai_request_samples').run().changes) || 0;
    },
    count() {
      return (
        Number(
          (database.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get() as SqlRow).n,
        ) || 0
      );
    },
    deleteExpired(options: ListOptions = {}) {
      // S-03：清理与写入共用短 busy_timeout 连接；锁等待超时快速抛出，
      // 由 runSamplingRetention 吞掉并在下一轮继续，不用主连接等待 5s。
      const conn = writer.get() || database;
      return deleteExpiredRows(conn, {
        now: options.now ?? Date.now(),
        retentionHours: options.retentionHours ?? 24,
        maxTotal: options.maxTotal ?? 20_000,
      });
    },
    dispose() {
      writer.dispose();
    },
  };
}
