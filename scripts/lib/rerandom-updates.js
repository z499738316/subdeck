/*
 * P8-R3 slug 写入：只按 id + 旧 slug 精确命中，任何未命中立即中止事务。
 * 旧 slug 为空字符串同样可以命中（SQLite `IS` 语义）；不允许盲写。
 */

const TABLE_BY_NAME = new Map([
  ['resources', 'resources'],
  ['aggregates', 'aggregates'],
  ['mcp_servers', 'mcp_servers'],
  ['mcp_aggregations', 'mcp_aggregations'],
]);

function slugUpdateSql(entry) {
  const table = TABLE_BY_NAME.get(entry.table);
  if (!table) return null;
  return `UPDATE ${table} SET slug = ? WHERE id = ? AND slug IS ?`;
}

function applyEntry(db, entry) {
  if (entry.new_slug === entry.old_slug) {
    throw new Error(`重随机未改变对象：${entry.table} id=${entry.id}`);
  }
  if (entry.table === 'mcp_aggregation_servers') {
    const result = db
      .prepare(
        `UPDATE mcp_aggregation_servers SET slug = ?
         WHERE id = ? AND aggregation_id = ? AND slug IS ?`,
      )
      .run(entry.new_slug, entry.id, entry.aggregation_id, entry.old_slug);
    if (Number(result.changes) !== 1) {
      throw new Error(`slug 更新未命中：mcp_aggregation_servers id=${entry.id}`);
    }
    return;
  }
  if (entry.table === 'settings') {
    const result = entry.insert
      ? db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(entry.key, entry.new_slug)
      : db
          .prepare('UPDATE settings SET value = ? WHERE key = ? AND value IS ?')
          .run(entry.new_slug, entry.key, entry.old_slug);
    if (Number(result.changes) !== 1) {
      throw new Error(
        `${entry.insert ? 'slug 插入' : 'slug 更新'}未命中：settings key=${entry.key}`,
      );
    }
    return;
  }
  const sql = slugUpdateSql(entry);
  if (!sql) throw new Error(`未知的 slug 表：${String(entry.table)}`);
  const result = db.prepare(sql).run(entry.new_slug, entry.id, entry.old_slug);
  if (Number(result.changes) !== 1) {
    throw new Error(`slug 更新未命中：${entry.table} id=${entry.id}`);
  }
}

export function applyRerandomSlugUpdates(db, entries, onAfterFirstUpdate) {
  let updated = 0;
  for (const entry of entries) {
    applyEntry(db, entry);
    updated += 1;
    if (updated === 1 && typeof onAfterFirstUpdate === 'function') onAfterFirstUpdate();
  }
  return updated;
}
