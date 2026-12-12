/* B6a 后台任务公共 helper：设置读取/定时器/版本清理/体检调度。 */
import { errText } from '../../infra/logger.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const TASK_TIME = Object.freeze({ MINUTE, HOUR, DAY });
export { DAY, HOUR, MINUTE };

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

interface VersionRow extends SqlRow {
  id: number;
  v: number;
  created_at: string;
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

function setTimer(ctx: TimerContext, name: string, timer: NodeJS.Timeout): NodeJS.Timeout {
  if (timer?.unref) timer.unref();
  ctx.timers.set(name, timer);
  return timer;
}

function clearTimer(ctx: TimerContext, name: string): void {
  const timer = ctx.timers.get(name);
  if (!timer) return;
  clearInterval(timer);
  clearTimeout(timer);
  ctx.timers.delete(name);
}

function guarded(ctx: { log: LogSink }, name: string, fn: () => unknown): void {
  try {
    const result = fn();
    if (result && typeof (result as Catchable).catch === 'function') {
      (result as Required<Catchable>).catch((err) =>
        ctx.log.warn(`${name} 失败`, { error: errText(errLike(err)) }),
      );
    }
  } catch (err) {
    ctx.log.warn(`${name} 失败`, { error: errText(errLike(err)) });
  }
}

function daily(ctx: TimerContext & { log: LogSink }, name: string, run: () => unknown): void {
  const initial = setTimeout(() => guarded(ctx, name, run), 0);
  if (initial.unref) initial.unref();
  setTimer(
    ctx,
    name,
    setInterval(() => guarded(ctx, name, run), DAY),
  );
}

function cleanupVersionTable(
  ctx: { db: PlatformDatabase },
  table: string,
  idColumn: string,
): number {
  const { db } = ctx;
  const retentionCount = readPositiveInt(db, 'version_retention_count', 50);
  const retentionDays = readPositiveInt(db, 'version_retention_days', 180);
  const cutoff = iso(Date.now() - retentionDays * DAY);
  const ids = db.prepare(`SELECT DISTINCT ${idColumn} AS id FROM ${table}`).all() as {
    id: number;
  }[];
  let removed = 0;
  for (const item of ids) {
    const rows = db
      .prepare(
        `SELECT id, version_no AS v, created_at FROM ${table} WHERE ${idColumn} = ? ORDER BY v DESC`,
      )
      .all(Number(item.id)) as VersionRow[];
    rows.forEach((row, index) => {
      if (index === 0) return;
      if (index >= retentionCount || row.created_at < cutoff) {
        removed +=
          Number(db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(Number(row.id)).changes) || 0;
      }
    });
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
  const first = setTimeout(() => void guarded(ctx, config.label, () => tick(state)), 30_000);
  if (first.unref) first.unref();
  setTimer(
    ctx,
    config.stopKey,
    setInterval(() => void guarded(ctx, config.label, () => tick(state)), 5 * MINUTE),
  );
}

export {
  readSetting,
  readAuto,
  readPositiveInt,
  iso,
  setTimer,
  clearTimer,
  guarded,
  daily,
  cleanupVersionTable,
  markInterrupted,
  startChecks,
};
