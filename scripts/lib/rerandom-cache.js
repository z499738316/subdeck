import { tableExists } from './migration-util.js';

/*
 * 派生缓存失效（P8-R3 §4.6）：只更新、不删除，行数保持不变。
 *
 * - aggregate_tvbox_cache：清空 content/cached_at/signature/last_error；
 * - aggregates.cached_content/cached_at：清空遗留缓存。
 * TVBox 聚合缓存签名不含成员 slug，若不清空，TTL 内可能继续内嵌旧地址。
 * 旧库缺表/缺列时容忍（存在才清理）。
 */

function columnsOf(db, table) {
  if (!tableExists(db, table)) return [];
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((column) => column.name);
}

function updateColumns(db, table, columns, assignments) {
  const targets = assignments.filter((item) => columns.includes(item.column));
  if (!targets.length) return 0;
  const sql = `UPDATE ${table} SET ${targets.map((item) => `${item.column} = ${item.value}`).join(', ')}`;
  return Number(db.prepare(sql).run().changes);
}

export function invalidateRerandomCaches(db) {
  const cacheColumns = columnsOf(db, 'aggregate_tvbox_cache');
  const cacheRows = updateColumns(db, 'aggregate_tvbox_cache', cacheColumns, [
    { column: 'content', value: "''" },
    { column: 'cached_at', value: "''" },
    { column: 'signature', value: "''" },
    { column: 'last_error', value: 'NULL' },
  ]);
  const aggregateColumns = columnsOf(db, 'aggregates');
  const cachedAggregates = updateColumns(db, 'aggregates', aggregateColumns, [
    { column: 'cached_content', value: 'NULL' },
    { column: 'cached_at', value: 'NULL' },
  ]);
  return { cache_rows: cacheRows, cached_aggregates: cachedAggregates };
}

function activeCacheRows(db) {
  const columns = columnsOf(db, 'aggregate_tvbox_cache');
  if (!columns.length) return 0;
  const conditions = [];
  if (columns.includes('content')) conditions.push("content <> ''");
  if (columns.includes('cached_at')) conditions.push("cached_at <> ''");
  if (columns.includes('signature')) conditions.push("signature <> ''");
  if (columns.includes('last_error')) conditions.push('last_error IS NOT NULL');
  if (!conditions.length) return 0;
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM aggregate_tvbox_cache WHERE ${conditions.join(' OR ')}`)
    .get();
  return Number(row.count);
}

function activeAggregateCaches(db) {
  const columns = columnsOf(db, 'aggregates');
  const conditions = [];
  if (columns.includes('cached_content')) conditions.push('cached_content IS NOT NULL');
  if (columns.includes('cached_at')) conditions.push('cached_at IS NOT NULL');
  if (!conditions.length) return 0;
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM aggregates WHERE ${conditions.join(' OR ')}`)
    .get();
  return Number(row.count);
}

/** 提交前校验：所有派生缓存必须已清空（行数由全表行数校验负责）。 */
export function validateRerandomCaches(db) {
  if (activeCacheRows(db) !== 0) throw new Error('TVBox 聚合缓存未完全失效：aggregate_tvbox_cache');
  if (activeAggregateCaches(db) !== 0) throw new Error('聚合遗留缓存未完全清空：aggregates');
}
