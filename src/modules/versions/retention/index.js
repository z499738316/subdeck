/*
 * 资源版本保留策略清理域（S6-2 自 src/versions.js 原样移出）。
 * SQL、批次、事务与“始终保留最新 1 个”的边界不变；定时器单例只有一份。
 */
import { db } from '../../../db.js';
import { readVersionRetention } from '../../../settings.js';
import { logVersionError, parsePositiveInt } from '../shared.js';

const CLEANUP_BATCH_SIZE = 500;

/**
 * 清理单个资源的历史版本。按数量或天数先到者删除，但始终保留最新 1 个。
 * 每批最多 500 条，单批事务；返回删除条数。
 */
export function cleanupResourceVersions(resourceId, retention = readVersionRetention()) {
  const id = parsePositiveInt(resourceId);
  if (id === null) return 0;
  const count = Math.max(1, Number(retention?.count) || 50);
  const days = Math.max(1, Number(retention?.days) || 180);
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, version_no, created_at FROM resource_versions
        WHERE resource_id = ?
        ORDER BY version_no DESC`,
    )
    .all(id);

  const removeIds = [];
  rows.forEach((row, index) => {
    if (index === 0) return;
    if (index >= count || row.created_at < cutoff) removeIds.push(Number(row.id));
  });

  let removed = 0;
  for (let offset = 0; offset < removeIds.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = removeIds.slice(offset, offset + CLEANUP_BATCH_SIZE);
    if (!batch.length) continue;
    const placeholders = batch.map(() => '?').join(',');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db
        .prepare(`DELETE FROM resource_versions WHERE id IN (${placeholders})`)
        .run(...batch);
      db.exec('COMMIT');
      removed += Number(result.changes) || 0;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 事务已结束 */
      }
      throw err;
    }
  }
  return removed;
}

/** 全库清理；清理失败记日志并继续处理其他资源，不影响当前内容。 */
export function cleanupAllResourceVersions(retention = readVersionRetention()) {
  let removed = 0;
  let failed = 0;
  const rows = db.prepare('SELECT DISTINCT resource_id FROM resource_versions').all();
  for (const row of rows) {
    try {
      removed += cleanupResourceVersions(row.resource_id, retention);
    } catch (err) {
      failed += 1;
      logVersionError('清理失败', row.resource_id, err);
    }
  }
  return { removed, failed };
}

let retentionTimer = null;

/** 启动清理：进程启动后执行一次，此后每 24 小时一次；定时器不阻止进程退出。 */
export function startVersionRetention({ now = false } = {}) {
  if (retentionTimer) return;
  const run = () => {
    try {
      cleanupAllResourceVersions();
    } catch (err) {
      logVersionError('全库清理失败', 0, err);
    }
  };
  if (now) run();
  else {
    const initial = setTimeout(run, 0);
    initial.unref?.();
  }
  retentionTimer = setInterval(run, 24 * 60 * 60 * 1000);
  retentionTimer.unref?.();
}

export function stopVersionRetention() {
  if (!retentionTimer) return;
  clearInterval(retentionTimer);
  retentionTimer = null;
}
