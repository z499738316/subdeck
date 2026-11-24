/*
 * 书源体检保留策略域（S6-1 自 src/book-source-checks.js 原样移出）。
 *
 * 只接收 db 与根门面注入的 isoFrom：SQL 文本、绑定值、执行顺序与阈值
 * （单书源 10 条 / 90 天保底 1 条、批次 50 条、每轮 ≤500）逐字节保持；
 * deleteIds 保持目录内私有，表名只由调用点字面量传入，不参数化、不导出。
 *
 * purgeBookSourceCheckData 按 base 的四步顺序拆为四个小函数（180 天 checks →
 * 每源 10 条/90 天 → 180 天 runs → 批次 50 条），只为满足新文件函数 ≤60 行，
 * 不改变 SQL、绑定值、阈值与执行顺序。
 */
import { db } from '../../../db.js';

function deleteIds(table, ids) {
  if (!ids.length) return;
  const stmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
  for (const id of ids) stmt.run(id);
}

function deleteAgedCheckRows(cutoff180) {
  const oldRows = db
    .prepare('SELECT id FROM book_source_checks WHERE checked_at < ? LIMIT 500')
    .all(cutoff180);
  if (oldRows.length)
    deleteIds(
      'book_source_checks',
      oldRows.map((row) => row.id),
    );
  return oldRows.length;
}

function deleteExcessCheckRows(cutoff90, remaining) {
  const extra = db
    .prepare(
      `SELECT id FROM (
           SELECT id, checked_at,
             ROW_NUMBER() OVER (PARTITION BY source_hash ORDER BY id DESC) AS rn
           FROM book_source_checks
         )
         WHERE rn > 10 OR (rn > 1 AND checked_at < ?)
         LIMIT ?`,
    )
    .all(cutoff90, remaining);
  if (extra.length)
    deleteIds(
      'book_source_checks',
      extra.map((row) => row.id),
    );
  return extra.length;
}

function deleteAgedRunRows(cutoff180) {
  const oldRuns = db
    .prepare('SELECT run_id FROM book_source_check_runs WHERE started_at < ? LIMIT 500')
    .all(cutoff180);
  if (oldRuns.length) {
    const stmt = db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?');
    for (const row of oldRuns) stmt.run(row.run_id);
  }
  return oldRuns.length;
}

function deleteExcessRunRows(remaining) {
  const extraRuns = db
    .prepare(
      `SELECT run_id FROM (
           SELECT run_id, ROW_NUMBER() OVER (ORDER BY started_at DESC, run_id DESC) AS rn
           FROM book_source_check_runs
         )
         WHERE rn > 50
         LIMIT ?`,
    )
    .all(remaining);
  if (extraRuns.length) {
    const stmt = db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?');
    for (const row of extraRuns) stmt.run(row.run_id);
  }
  return extraRuns.length;
}

function purgeBookSourceCheckDataWithDeps(deps, now = Date.now()) {
  const cutoff90 = deps.isoFrom(now - 90 * 24 * 3600 * 1000);
  const cutoff180 = deps.isoFrom(now - 180 * 24 * 3600 * 1000);
  let deleted = 0;
  deleted += deleteAgedCheckRows(cutoff180);
  if (deleted < 500) deleted += deleteExcessCheckRows(cutoff90, 500 - deleted);
  let deletedRuns = 0;
  deletedRuns += deleteAgedRunRows(cutoff180);
  if (deletedRuns < 500) deletedRuns += deleteExcessRunRows(500 - deletedRuns);
  return { checks: deleted, runs: deletedRuns };
}

/** 进程重启：把未完成批次标记为中断，不自动续跑。 */
function markInterruptedBookSourceRunsWithDeps(deps, now = Date.now()) {
  const info = db
    .prepare(
      `UPDATE book_source_check_runs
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

export function createBookSourceMaintenanceDomain(deps) {
  const purgeBookSourceCheckData = (now = Date.now()) =>
    purgeBookSourceCheckDataWithDeps(deps, now);
  const markInterruptedBookSourceRuns = (now = Date.now()) =>
    markInterruptedBookSourceRunsWithDeps(deps, now);
  return { purgeBookSourceCheckData, markInterruptedBookSourceRuns };
}
