import { db } from './connection.js';
import { findResourceById } from './resources.js';

/* ------------------------------------------------------------------ */
/* 第三方来源自动更新                                                  */
/* ------------------------------------------------------------------ */

/** 列出到期的自动更新资源；只取同步所需的元信息，不加载内容。 */
export function listResourcesDueForSync({ now = Date.now(), limit = 5 } = {}) {
  const rows = db
    .prepare(
      `SELECT id, source_url, source_interval, source_checked_at, created_at
         FROM resources
        WHERE source_url <> '' AND source_auto_update = 1 AND enabled = 1`,
    )
    .all();
  const due = [];
  for (const row of rows) {
    const interval = Math.max(300, Number(row.source_interval) || 21600);
    const checked = Date.parse(row.source_checked_at || row.created_at || '') || 0;
    if (now - checked >= interval * 1000) {
      due.push({ id: Number(row.id), lastCheckedAt: checked });
    }
  }
  due.sort((a, b) => a.lastCheckedAt - b.lastCheckedAt);
  return due.slice(0, Math.max(1, limit)).map((item) => item.id);
}

/**
 * 应用一次成功的来源同步。内容未变化时只刷新检查时间，不增加 revision，
 * 避免客户端和编辑器因为每次轮询都产生“已更新”。
 * 返回 { changed, skipped }；skipped 表示同步期间资源被手动修改或删除。
 */
export function applyResourceSync(id, expectedRevision, content) {
  const current = findResourceById(id);
  if (!current) return { changed: false, skipped: 'deleted' };
  if (current.revision !== expectedRevision) {
    return { changed: false, skipped: 'modified' };
  }

  const now = new Date().toISOString();
  if (current.content === content) {
    db.prepare(
      `UPDATE resources
          SET source_checked_at = ?, source_synced_at = ?, source_error = ''
        WHERE id = ?`,
    ).run(now, now, Number(id));
    return { changed: false, skipped: '' };
  }

  const result = db
    .prepare(
      `UPDATE resources SET
        content = ?, source_checked_at = ?, source_synced_at = ?, source_error = '',
        revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    )
    .run(content, now, now, now, Number(id), expectedRevision);
  if (!result.changes) return { changed: false, skipped: 'modified' };
  // W2-D4：定时/手动从来源拉取的新内容同样立即使直播频道缓存失效。
  if (current.kind === 'tvbox_json') {
    db.prepare('DELETE FROM tvbox_live_channels WHERE resource_id = ?').run(Number(id));
  }
  return { changed: true, skipped: '' };
}

export function markResourceSyncChecked(id) {
  const now = new Date().toISOString();
  db.prepare('UPDATE resources SET source_checked_at = ? WHERE id = ?').run(now, Number(id));
}

export function recordResourceSyncFailure(id, message, expectedRevision = null) {
  const now = new Date().toISOString();
  const sql =
    expectedRevision === null
      ? 'UPDATE resources SET source_checked_at = ?, source_error = ? WHERE id = ?'
      : 'UPDATE resources SET source_checked_at = ?, source_error = ? WHERE id = ? AND revision = ?';
  const params =
    expectedRevision === null
      ? [now, String(message || '同步失败').slice(0, 500), Number(id)]
      : [now, String(message || '同步失败').slice(0, 500), Number(id), expectedRevision];
  db.prepare(sql).run(...params);
}
