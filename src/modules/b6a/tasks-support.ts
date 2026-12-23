/* B6a 后台任务公共 helper：设置读取/定时器/版本清理/体检调度。 */
import { errText } from '../../infra/logger.js';
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const TASK_TIME = Object.freeze({ MINUTE, HOUR, DAY });
export { DAY, HOUR, MINUTE };

export const RETENTION_BATCH_SIZE = 500;
export const RETENTION_MAX_BATCHES_PER_TABLE = 4;
export const VERSION_RETENTION_BATCH_SIZE = RETENTION_BATCH_SIZE;
export const VERSION_RETENTION_MAX_BATCHES = RETENTION_MAX_BATCHES_PER_TABLE;

const NOTIFICATION_DELIVERY_KEEP = 200;
const TABLE_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

interface LogSink {
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

interface TimerContext {
  timers: Map<string, NodeJS.Timeout>;
}

interface TaskSupportContext extends TimerContext {
  db: PlatformDatabase;
  log: LogSink;
  stopped: Set<string>;
  trackPromise?: (promise: Promise<unknown>) => void;
  signal?: AbortSignal;
}

interface Catchable {
  catch?: (onRejected: (err: unknown) => void) => unknown;
}

interface CheckService {
  activeRun?: () => unknown;
  startRun?: (input: { scope: { mode: string } }) => Promise<unknown>;
}

interface CheckConfig {
  key: string;
  label: string;
  stopKey: string;
  autoKey: string;
  autoFallback: boolean;
  intervalKey: string;
  intervalFallback: number;
  service?: CheckService | null;
}

/** catch 变量（unknown）的异常对象边界视图：只读取既有 message。 */
function errLike(err: unknown) {
  return err as { message?: unknown } | null | undefined;
}

function readSetting(db: PlatformDatabase, key: string, fallback: unknown = ''): unknown {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  } catch {
    return fallback;
  }
}

function readAuto(db: PlatformDatabase, key: string, fallback: boolean): boolean {
  const raw = String(readSetting(db, key, ''))
    .trim()
    .toLowerCase();
  if (!raw) return fallback;
  return !['0', 'false', 'off', 'no'].includes(raw);
}

function readPositiveInt(db: PlatformDatabase, key: string, fallback: number): number {
  const value = Number(String(readSetting(db, key, '')).trim());
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function iso(ms: unknown): string {
  return new Date(Number(ms)).toISOString();
}

function timerGroupKeys(name: string): string[] {
  const base = name.endsWith('#initial') ? name.slice(0, -'#initial'.length) : name;
  return [base, `${base}#initial`];
}

function stopTimerHandle(timer: NodeJS.Timeout): void {
  clearInterval(timer);
  clearTimeout(timer);
}

function setTimer(ctx: TimerContext, name: string, timer: NodeJS.Timeout): NodeJS.Timeout {
  const previous = ctx.timers.get(name);
  if (previous && previous !== timer) stopTimerHandle(previous);
  if (timer?.unref) timer.unref();
  ctx.timers.set(name, timer);
  return timer;
}

/** 首次延迟执行：与 interval 同组存放（name#initial），stopAll/clearTimer 一并清理。 */
function scheduleInitial(
  ctx: TimerContext,
  name: string,
  run: () => unknown,
  delayMs: number,
): NodeJS.Timeout {
  const key = `${name}#initial`;
  const previous = ctx.timers.get(key);
  if (previous) stopTimerHandle(previous);
  const timer = setTimeout(() => {
    if (ctx.timers.get(key) === timer) ctx.timers.delete(key);
    run();
  }, delayMs);
  return setTimer(ctx, key, timer);
}

function clearTimer(ctx: TimerContext, name: string): void {
  for (const key of timerGroupKeys(name)) {
    const timer = ctx.timers.get(key);
    if (!timer) continue;
    stopTimerHandle(timer);
    ctx.timers.delete(key);
  }
}

function guarded(
  ctx: { log: LogSink; trackPromise?: (promise: Promise<unknown>) => void },
  name: string,
  fn: () => unknown,
): void {
  try {
    const result = fn();
    if (result && typeof (result as Catchable).catch === 'function') {
      const tracked = (result as Promise<unknown>).catch((err) =>
        ctx.log.warn(`${name} 失败`, { error: errText(errLike(err)) }),
      );
      ctx.trackPromise?.(tracked);
    }
  } catch (err) {
    ctx.log.warn(`${name} 失败`, { error: errText(errLike(err)) });
  }
}

function daily(ctx: TimerContext & { log: LogSink }, name: string, run: () => unknown): void {
  scheduleInitial(ctx, name, () => guarded(ctx, name, run), 0);
  setTimer(
    ctx,
    name,
    setInterval(() => guarded(ctx, name, run), DAY),
  );
}

function assertIdentifier(value: string): string {
  if (!TABLE_NAME_PATTERN.test(value)) throw new TypeError('非法的表名或列名');
  return value;
}

function cleanupVersionTable(
  ctx: { db: PlatformDatabase; clock?: () => number },
  table: string,
  idColumn: string,
): number {
  const { db } = ctx;
  const safeTable = assertIdentifier(table);
  const safeColumn = assertIdentifier(idColumn);
  const retentionCount = readPositiveInt(db, 'version_retention_count', 50);
  const retentionDays = readPositiveInt(db, 'version_retention_days', 180);
  const now = typeof ctx.clock === 'function' ? Number(ctx.clock()) : Date.now();
  const cutoff = iso(
    Number.isFinite(now) ? now - retentionDays * DAY : Date.now() - retentionDays * DAY,
  );
  const sql = `DELETE FROM ${safeTable}
    WHERE id IN (
      SELECT id FROM (
        SELECT id, row_number() OVER (PARTITION BY ${safeColumn} ORDER BY version_no DESC) AS rn,
               created_at
          FROM ${safeTable}
      )
      WHERE rn > ? OR (rn > 1 AND created_at < ?)
      ORDER BY id LIMIT ?
    )`;
  const statement = db.prepare(sql);
  let removed = 0;
  for (let round = 0; round < VERSION_RETENTION_MAX_BATCHES; round += 1) {
    const changes =
      Number(statement.run(retentionCount, cutoff, VERSION_RETENTION_BATCH_SIZE).changes) || 0;
    removed += changes;
    if (changes < VERSION_RETENTION_BATCH_SIZE) break;
  }
  return removed;
}

function markInterrupted(ctx: { db: PlatformDatabase; log: LogSink }, table: string): void {
  try {
    const now = Date.now();
    ctx.db
      .prepare(
        `UPDATE ${table}
            SET interrupted = 1, finished_at = ?,
                not_started = MAX(0, total - checked),
                duration_ms = CASE
                  WHEN started_at IS NULL THEN 0
                  ELSE ? - CAST(strftime('%s', started_at) AS INTEGER) * 1000
                END
          WHERE finished_at IS NULL`,
      )
      .run(iso(now), now);
  } catch (err) {
    ctx.log.warn('启动标记中断体检失败', { error: errText(errLike(err)) });
  }
}

function checkTick(
  ctx: TaskSupportContext,
  { key, autoKey, autoFallback, intervalKey, intervalFallback, service }: CheckConfig,
) {
  return async function tick(state: { lastRun: number }) {
    if (!readAuto(ctx.db, autoKey, autoFallback)) return;
    const hours = readPositiveInt(ctx.db, intervalKey, intervalFallback);
    if (Date.now() - state.lastRun < hours * HOUR) return;
    if (service?.activeRun?.()) return;
    state.lastRun = Date.now();
    try {
      // 缺少服务时 base 的 service.startRun 同样抛 TypeError 并被同一 catch 记录。
      if (!service || typeof service.startRun !== 'function') {
        throw new TypeError('体检服务未注入');
      }
      await service.startRun({ scope: { mode: 'all' } });
    } catch (err) {
      ctx.log.warn(`${key}自动体检失败`, { error: errText(errLike(err)) });
    }
  };
}

function startChecks(ctx: TaskSupportContext, config: CheckConfig): void {
  if (ctx.stopped.has(config.stopKey)) return;
  const state = { lastRun: 0 };
  const tick = checkTick(ctx, config);
  scheduleInitial(ctx, config.stopKey, () => guarded(ctx, config.label, () => tick(state)), 30_000);
  setTimer(
    ctx,
    config.stopKey,
    setInterval(() => void guarded(ctx, config.label, () => tick(state)), 5 * MINUTE),
  );
}

interface RetentionLog {
  warn?: (message: string, fields?: Record<string, unknown>) => void;
}

interface RetentionServices {
  b5a?: { pruneAiUsageCounters?: () => unknown };
}

export interface LogRetentionContext {
  db: PlatformDatabase;
  clock?: () => number;
  services?: RetentionServices | null;
  log?: RetentionLog | null;
}

interface RetentionDeleteSpec {
  table: string;
  whereSql: string;
  params: SqlValue[];
  keyColumn?: string;
}

function retentionNow(ctx: { clock?: () => number }): number {
  try {
    const value = typeof ctx.clock === 'function' ? Number(ctx.clock()) : Date.now();
    return Number.isFinite(value) ? value : Date.now();
  } catch {
    return Date.now();
  }
}

interface DeleteResult {
  removed: number;
  batches: number;
}

function deleteInBatches(
  db: PlatformDatabase,
  spec: RetentionDeleteSpec,
  options: { batchSize?: number; maxBatches?: number } = {},
): DeleteResult {
  const table = assertIdentifier(spec.table);
  const keyColumn = assertIdentifier(spec.keyColumn || 'id');
  const batchSize = Math.max(1, Number(options.batchSize) || RETENTION_BATCH_SIZE);
  const maxBatches = Math.max(1, Number(options.maxBatches) || RETENTION_MAX_BATCHES_PER_TABLE);
  const statement = db.prepare(
    `DELETE FROM ${table}
      WHERE ${keyColumn} IN (
        SELECT ${keyColumn} FROM ${table} WHERE ${spec.whereSql} ORDER BY ${keyColumn} LIMIT ?
      )`,
  );
  let removed = 0;
  let batches = 0;
  for (let round = 0; round < maxBatches; round += 1) {
    const changes = Number(statement.run(...spec.params, batchSize).changes) || 0;
    removed += changes;
    batches += 1;
    if (changes < batchSize) break;
  }
  return { removed, batches };
}

function safeRetentionDelete(
  ctx: LogRetentionContext,
  spec: RetentionDeleteSpec,
  options: { maxBatches?: number } = {},
): number {
  try {
    return deleteInBatches(ctx.db, spec, options).batches;
  } catch (err) {
    const error = err as { name?: unknown; code?: unknown } | null | undefined;
    ctx.log?.warn?.(`${spec.table} 保留清理失败`, { name: error?.name, code: error?.code });
    return 0;
  }
}

function pruneAiCounters(services: RetentionServices | null | undefined): void {
  try {
    services?.b5a?.pruneAiUsageCounters?.();
  } catch {
    /* 计数清理失败不影响日志清理 */
  }
}

/** 一次日志/通知/AI 计数保留清理；导出供单测直接调用。 */
export function runLogRetention(ctx: LogRetentionContext): void {
  const now = retentionNow(ctx);
  const days = readPositiveInt(ctx.db, 'log_retention_days', 90);
  const specs: RetentionDeleteSpec[] = [
    { table: 'access_logs', whereSql: 'created_at < ?', params: [iso(now - days * DAY)] },
    { table: 'audit_logs', whereSql: 'created_at < ?', params: [iso(now - 365 * DAY)] },
    {
      table: 'notification_deliveries',
      whereSql: 'created_at < ?',
      params: [iso(now - 30 * DAY)],
    },
    {
      table: 'notification_deliveries',
      whereSql: 'id NOT IN (SELECT id FROM notification_deliveries ORDER BY id DESC LIMIT ?)',
      params: [NOTIFICATION_DELIVERY_KEEP],
    },
    {
      table: 'notification_event_state',
      keyColumn: 'rowid',
      whereSql: 'last_dispatched_at < ?',
      params: [iso(now - 90 * DAY)],
    },
  ];
  const budgets = new Map<string, number>();
  for (const spec of specs) {
    const remaining = budgets.get(spec.table) ?? RETENTION_MAX_BATCHES_PER_TABLE;
    if (remaining <= 0) continue;
    const used = safeRetentionDelete(ctx, spec, { maxBatches: remaining });
    budgets.set(spec.table, remaining - used);
  }
  pruneAiCounters(ctx.services);
}

export function runHostRetentionCycle(ctx: LogRetentionContext): void {
  const now = retentionNow(ctx);
  safeRetentionDelete(ctx, {
    table: 'host_samples',
    whereSql: 'received_ms < ?',
    params: [Math.floor(now - DAY)],
  });
  safeRetentionDelete(ctx, {
    table: 'host_install_links',
    keyColumn: 'id_hash',
    whereSql: 'used_ms IS NOT NULL OR expires_ms < ?',
    params: [Math.floor(now)],
  });
}

export function runMonitorRetentionCycle(ctx: LogRetentionContext): void {
  const now = retentionNow(ctx);
  safeRetentionDelete(ctx, {
    table: 'service_heartbeats',
    whereSql: 'checked_at < ?',
    params: [iso(now - 30 * DAY)],
  });
}

export function startVersionRetention(ctx: TaskSupportContext & { clock?: () => number }): void {
  if (ctx.stopped.has('version-retention')) return;
  daily(ctx, 'version-retention', () =>
    cleanupVersionTable(ctx, 'resource_versions', 'resource_id'),
  );
}

export function startAggregateVersionRetention(
  ctx: TaskSupportContext & { clock?: () => number },
): void {
  if (ctx.stopped.has('aggregate-version-retention')) return;
  const run = () =>
    Number(cleanupVersionTable(ctx, 'aggregate_versions', 'aggregate_id')) +
    Number(cleanupVersionTable(ctx, 'mcp_aggregation_versions', 'aggregation_id'));
  daily(ctx, 'aggregate-version-retention', run);
}

export {
  readSetting,
  readAuto,
  readPositiveInt,
  iso,
  retentionNow,
  setTimer,
  scheduleInitial,
  clearTimer,
  guarded,
  daily,
  cleanupVersionTable,
  markInterrupted,
  startChecks,
  taskStopped,
  trackTask,
  drainTasks,
};

function taskStopped(ctx: { stopped?: Set<string>; signal?: AbortSignal }, name: string): boolean {
  return Boolean(ctx.signal?.aborted || ctx.stopped?.has(name));
}

function trackTask(ctx: { pending: Set<Promise<void>> }, promise: Promise<unknown>): void {
  const wrapped = Promise.resolve(promise).then(
    () => undefined,
    () => undefined,
  );
  ctx.pending.add(wrapped);
  void wrapped.then(() => {
    ctx.pending.delete(wrapped);
  });
}

async function drainTasks(
  ctx: { pending: Set<Promise<void>> },
  options?: { budgetMs?: number } | number,
): Promise<{ settled: boolean; pending: number }> {
  const raw = typeof options === 'number' ? options : options?.budgetMs;
  const numeric = raw === undefined ? 1000 : Number(raw);
  const budgetMs = Math.max(0, Number.isFinite(numeric) ? numeric : 1000);
  if (!ctx.pending.size) return { settled: true, pending: 0 };
  if (budgetMs <= 0) return { settled: false, pending: ctx.pending.size };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), budgetMs);
    timer.unref?.();
  });
  const done = Promise.all([...ctx.pending]).then(() => 'done' as const);
  const outcome = await Promise.race([done, timeout]);
  if (timer) clearTimeout(timer);
  return { settled: outcome === 'done', pending: ctx.pending.size };
}

/** 资源自动同步到期行（SELECT 列见 resourceSyncDueRows）。 */
export interface SyncRow extends SqlRow {
  id: number;
  revision: number;
  source_synced_at: string | null;
}

/**
 * 有效期区间与默认间隔（与 resources/intervals.ts 同口径）：
 * 5 分钟–30 天；NULL/非数值/非正数回退默认 6 小时。纯常量 SQL，不拼接设置值。
 */
const EFFECTIVE_SOURCE_INTERVAL_SQL = `(
  CASE
    WHEN source_interval IS NOT NULL AND CAST(source_interval AS REAL) > 0
      THEN MIN(2592000.0, MAX(300.0, CAST(source_interval AS REAL)))
    ELSE 21600.0
  END
)`;

/**
 * 资源自动同步的到期查询：到期条件与 LIMIT 必须同一条 SQL。
 * 成功（source_error 为空）按 source_synced_at + 有效间隔；失败按 source_checked_at + 有效间隔。
 */
export function resourceSyncDueRows(db: PlatformDatabase, now = Date.now(), limit = 20): SyncRow[] {
  const nowIso = new Date(now).toISOString();
  return db
    .prepare(
      `SELECT id, name, kind, source_url, revision, source_interval, source_synced_at
         FROM resources
        WHERE source_auto_update = 1 AND enabled = 1 AND merged_into IS NULL
          AND source_url <> ''
          AND (
            (
              COALESCE(source_error, '') = ''
              AND (
                source_synced_at IS NULL OR source_synced_at = ''
                OR julianday(source_synced_at) IS NULL
                OR julianday(source_synced_at) + ${EFFECTIVE_SOURCE_INTERVAL_SQL} / 86400.0
                   <= julianday(?)
              )
            )
            OR (
              COALESCE(source_error, '') <> ''
              AND (
                source_checked_at IS NULL OR source_checked_at = ''
                OR julianday(source_checked_at) IS NULL
                OR julianday(source_checked_at) + ${EFFECTIVE_SOURCE_INTERVAL_SQL} / 86400.0
                   <= julianday(?)
              )
            )
          )
        ORDER BY id ASC LIMIT ?`,
    )
    .all(nowIso, nowIso, limit) as SyncRow[];
}
