/* B6a 后台任务公共 helper：设置读取/定时器/版本清理/体检调度。 */
import { errText } from '../../infra/logger.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const TASK_TIME = Object.freeze({ MINUTE, HOUR, DAY });
export { DAY, HOUR, MINUTE };

function readSetting(db, key, fallback = '') {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  } catch {
    return fallback;
  }
}

function readAuto(db, key, fallback) {
  const raw = String(readSetting(db, key, ''))
    .trim()
    .toLowerCase();
  if (!raw) return fallback;
  return !['0', 'false', 'off', 'no'].includes(raw);
}

function readPositiveInt(db, key, fallback) {
  const value = Number(String(readSetting(db, key, '')).trim());
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function iso(ms) {
  return new Date(Number(ms)).toISOString();
}

function setTimer(ctx, name, timer) {
  if (timer?.unref) timer.unref();
  ctx.timers.set(name, timer);
  return timer;
}

function clearTimer(ctx, name) {
  const timer = ctx.timers.get(name);
  if (!timer) return;
  clearInterval(timer);
  clearTimeout(timer);
  ctx.timers.delete(name);
}

function guarded(ctx, name, fn) {
  try {
    const result = fn();
    if (result && typeof result.catch === 'function') {
      result.catch((err) => ctx.log.warn(`${name} 失败`, { error: errText(err) }));
    }
  } catch (err) {
    ctx.log.warn(`${name} 失败`, { error: errText(err) });
  }
}

function daily(ctx, name, run) {
  const initial = setTimeout(() => guarded(ctx, name, run), 0);
  if (initial.unref) initial.unref();
  setTimer(
    ctx,
    name,
    setInterval(() => guarded(ctx, name, run), DAY),
  );
}

function cleanupVersionTable(ctx, table, idColumn) {
  const { db } = ctx;
  const retentionCount = readPositiveInt(db, 'version_retention_count', 50);
  const retentionDays = readPositiveInt(db, 'version_retention_days', 180);
  const cutoff = iso(Date.now() - retentionDays * DAY);
  const ids = db.prepare(`SELECT DISTINCT ${idColumn} AS id FROM ${table}`).all();
  let removed = 0;
  for (const item of ids) {
    const rows = db
      .prepare(
        `SELECT id, version_no AS v, created_at FROM ${table} WHERE ${idColumn} = ? ORDER BY v DESC`,
      )
      .all(Number(item.id));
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

function markInterrupted(ctx, table) {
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
    ctx.log.warn('启动标记中断体检失败', { error: errText(err) });
  }
}

function checkTick(ctx, { key, autoKey, autoFallback, intervalKey, intervalFallback, service }) {
  return async function tick(state) {
    if (!readAuto(ctx.db, autoKey, autoFallback)) return;
    const hours = readPositiveInt(ctx.db, intervalKey, intervalFallback);
    if (Date.now() - state.lastRun < hours * HOUR) return;
    if (service?.activeRun?.()) return;
    state.lastRun = Date.now();
    try {
      await service.startRun({ scope: { mode: 'all' } });
    } catch (err) {
      ctx.log.warn(`${key}自动体检失败`, { error: errText(err) });
    }
  };
}

function startChecks(ctx, config) {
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
