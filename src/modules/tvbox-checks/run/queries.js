/* S4-22 C2：run 查询与取消（自 src/tvbox-checks.js 随迁，SQL 与文案零改动）。 */
import { HttpError } from '../../../errors.js';
import { db } from '../../../db.js';
import { activeRuns, publicRun } from './state.js';

export function getTvboxCheckRunWithDeps(deps, runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  const row = db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id);
  if (!row) throw new HttpError(404, 'TVBox 体检批次不存在或已过期');
  return publicRun(row, state || null);
}

export function cancelTvboxCheckRunWithDeps(deps, runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  if (!state || state.finished) {
    const row = db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id);
    if (!row) throw new HttpError(404, 'TVBox 体检批次不存在或已过期');
    if (row.finished_at) throw new HttpError(409, 'TVBox 体检批次已结束');
    throw new HttpError(409, 'TVBox 体检批次已中断，请重新发起');
  }
  if (state.cancelled) return { runId: id, cancelled: true };
  state.cancelled = true;
  db.prepare('UPDATE tvbox_check_runs SET cancelled = 1 WHERE run_id = ?').run(id);
  state.controller.abort();
  return { runId: id, cancelled: true };
}

export function listTvboxCheckRuns(limit, deps) {
  const size = Math.min(
    deps.TVBOX_CHECK_HISTORY_LIMIT,
    Math.max(1, Number(limit) || deps.TVBOX_CHECK_HISTORY_LIMIT),
  );
  const rows = db
    .prepare('SELECT * FROM tvbox_check_runs ORDER BY started_at DESC, run_id DESC LIMIT ?')
    .all(size);
  return rows.map((row) => publicRun(row, activeRuns.get(row.run_id) || null));
}

export function latestRunRow() {
  return db
    .prepare('SELECT * FROM tvbox_check_runs ORDER BY started_at DESC, run_id DESC LIMIT 1')
    .get();
}

export function latestCheckRows(now, deps) {
  const cutoff = deps.isoFrom(now - deps.TVBOX_CHECK_RETENTION_DAYS * 24 * 3600 * 1000);
  return db
    .prepare(
      `SELECT c.* FROM tvbox_checks c
       JOIN (
         SELECT resource_id, target_hash, MAX(id) AS id
         FROM tvbox_checks
         WHERE checked_at >= ? AND resource_id IS NOT NULL
         GROUP BY resource_id, target_hash
       ) m ON m.id = c.id`,
    )
    .all(cutoff);
}
