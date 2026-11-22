/* S4-22 C2：保留 / 中断 / 停止 / 启动（自 src/tvbox-checks.js 随迁，SQL 与操作顺序零改动）。 */
import { db } from '../../../db.js';
import { activeRuns } from './state.js';

export function purgeTvboxCheckData(now, deps) {
  const cutoff = deps.isoFrom(now - deps.TVBOX_CHECK_RETENTION_DAYS * 24 * 3600 * 1000);
  let deletedChecks = 0;
  let deletedRuns = 0;
  let deletedChannels = 0;

  const oldRuns = db
    .prepare('SELECT run_id FROM tvbox_check_runs WHERE started_at < ? LIMIT 500')
    .all(cutoff);
  const extraRuns = db
    .prepare(
      `SELECT run_id FROM (
         SELECT run_id, ROW_NUMBER() OVER (ORDER BY started_at DESC, run_id DESC) AS rn
         FROM tvbox_check_runs
       )
       WHERE rn > ?
       LIMIT 500`,
    )
    .all(deps.TVBOX_CHECK_HISTORY_LIMIT);
  const runIds = [...new Set([...oldRuns, ...extraRuns].map((row) => row.run_id))];
  for (const runId of runIds) {
    deletedChecks += db.prepare('DELETE FROM tvbox_checks WHERE run_id = ?').run(runId).changes;
    deletedChannels += db
      .prepare('DELETE FROM tvbox_live_channels WHERE run_id = ?')
      .run(runId).changes;
    deletedRuns += db.prepare('DELETE FROM tvbox_check_runs WHERE run_id = ?').run(runId).changes;
  }

  deletedChecks += db.prepare('DELETE FROM tvbox_checks WHERE checked_at < ?').run(cutoff).changes;
  deletedChannels += db
    .prepare('DELETE FROM tvbox_live_channels WHERE checked_at < ?')
    .run(cutoff).changes;
  return { checks: deletedChecks, runs: deletedRuns, channels: deletedChannels };
}

/** 进程重启：把未完成批次标记为中断，不自动续跑。 */
export function markInterruptedTvboxRuns(now, deps) {
  const info = db
    .prepare(
      `UPDATE tvbox_check_runs
       SET interrupted = 1,
           finished_at = ?,
           not_started = MAX(0, total - checked),
           duration_ms = CASE
             WHEN started_at IS NULL THEN 0
             ELSE ? - CAST(strftime('%s', started_at) AS INTEGER) * 1000
           END
       WHERE finished_at IS NULL`,
    )
    .run(deps.isoFrom(now), now);
  return Number(info.changes) || 0;
}

export function stopTvboxChecks() {
  for (const state of activeRuns.values()) {
    state.cancelled = true;
    state.controller.abort();
  }
}
