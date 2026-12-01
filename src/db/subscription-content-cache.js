/*
 * 代理订阅内容快照行级数据访问（属 aggregates 内容快照，SQL 归 db 私有子域；
 * aggregate 域不得出现 .prepare，见 root-facade-s6-6b-1 约束）。
 *
 * 只做单表参数化读写：主键 (aggregate_id, format_id)，聚合删除靠 FK 级联；
 * 读失败由调用方按无快照处理，写失败由调用方吞掉、不改变公开成功响应。
 */
import { db } from './connection.js';

export function readSubscriptionContentCacheRow(aggregateId, formatId) {
  return (
    db
      .prepare(
        `SELECT aggregate_id, format_id, signature, content, cached_at,
                last_error, last_failed_at
           FROM subscription_content_cache
          WHERE aggregate_id = ? AND format_id = ?`,
      )
      .get(Number(aggregateId), String(formatId)) || null
  );
}

export function writeSubscriptionContentCacheRow({
  aggregateId,
  formatId,
  signature,
  content,
  cachedAt,
}) {
  db.prepare(
    `INSERT INTO subscription_content_cache
      (aggregate_id, format_id, signature, content, cached_at, last_error, last_failed_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL)
     ON CONFLICT(aggregate_id, format_id) DO UPDATE SET
       signature = excluded.signature,
       content = excluded.content,
       cached_at = excluded.cached_at,
       last_error = NULL,
       last_failed_at = NULL`,
  ).run(
    Number(aggregateId),
    String(formatId),
    String(signature),
    String(content),
    String(cachedAt),
  );
}

/** 只有行存在且签名匹配时才写失败字段；返回 changes。 */
export function markSubscriptionContentCacheFailure({
  aggregateId,
  formatId,
  signature,
  failedAt,
  error,
}) {
  return db
    .prepare(
      `UPDATE subscription_content_cache
          SET last_error = ?, last_failed_at = ?
        WHERE aggregate_id = ? AND format_id = ? AND signature = ?`,
    )
    .run(String(error), String(failedAt), Number(aggregateId), String(formatId), String(signature))
    .changes;
}

/** 管理端元数据：不返回 content/signature；bytes 为 UTF-8 字节数。 */
export function listSubscriptionContentCacheInfo(aggregateId) {
  return db
    .prepare(
      `SELECT format_id,
              length(CAST(content AS BLOB)) AS bytes,
              cached_at,
              last_failed_at,
              last_error
         FROM subscription_content_cache
        WHERE aggregate_id = ?
        ORDER BY format_id ASC`,
    )
    .all(Number(aggregateId));
}

export function deleteSubscriptionContentCacheRows(aggregateId) {
  return db
    .prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?')
    .run(Number(aggregateId)).changes;
}

export function countSubscriptionContentCacheRows() {
  const row = db.prepare('SELECT COUNT(*) AS count FROM subscription_content_cache').get();
  return Number(row?.count) || 0;
}

export function deleteAllSubscriptionContentCacheRows() {
  return db.prepare('DELETE FROM subscription_content_cache').run().changes;
}
