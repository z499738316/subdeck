// 聚合写入编排（S6-6b-1 自 src/aggregates.js 搬入）：SQL 在 db 私有子域，
// 「写库 → 清缓存 → 回读」顺序与缓存清理时机保持 base 语义。
import { deleteAggregateRow, insertAggregateRow, updateAggregateRow } from '../../../db.js';
import { clearTvboxCache } from '../../../tvbox-aggregates.js';
import { clearAggregateContentCache } from './content-cache.js';
import { findAggregateById } from './queries.js';

export function insertAggregate(value) {
  const now = new Date().toISOString();
  const result = insertAggregateRow(value, now);
  return findAggregateById(result.lastInsertRowid);
}

export function updateAggregate(id, value) {
  const now = new Date().toISOString();
  updateAggregateRow(id, value, now);
  clearTvboxCache(id);
  // 配置/revision/启停变化后旧快照一律失效；签名失配是第二道防线。
  clearAggregateContentCache(id);
  return findAggregateById(id);
}

export function deleteAggregate(id) {
  clearTvboxCache(id);
  clearAggregateContentCache(id);
  return deleteAggregateRow(id).changes > 0;
}
