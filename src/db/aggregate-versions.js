import { db } from './connection.js';

/*
 * aggregate-versions 数据访问（S6-6 方案 A+）。
 *
 * 只承载 SQL 与事务：SQL 文本、占位符顺序、事务边界与 S6-6 base 逐字一致；
 * 不 import `src/modules/**`、`src/aggregates.js`、`src/profile.js`、`src/settings.js`
 * （无 db→业务倒置）。外部只能经 `src/db.js` 门面引用本目录（PRIVATE_DIRS）。
 */

export function findLatestAggregateVersionRow(aggregateId) {
  return (
    db
      .prepare(
        `SELECT * FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC
        LIMIT 1`,
      )
      .get(Number(aggregateId)) || null
  );
}

export function findAggregateVersionRowByHash(aggregateId, contentHash) {
  return (
    db
      .prepare(
        `SELECT * FROM aggregate_versions
          WHERE aggregate_id = ? AND content_hash = ?
          ORDER BY version_no DESC
          LIMIT 1`,
      )
      .get(aggregateId, contentHash) || null
  );
}

export function insertAggregateVersionRow({
  aggregateId,
  versionNo,
  createdAt,
  actor,
  source,
  contentBytes,
  contentHash,
  summaryJson,
  configJson,
  restoredFromVersionNo,
}) {
  const result = db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes,
         content_hash, summary, config_json, restored_from_version_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      aggregateId,
      versionNo,
      createdAt,
      actor,
      source,
      contentBytes,
      contentHash,
      summaryJson,
      configJson,
      restoredFromVersionNo,
    );
  return db.prepare('SELECT * FROM aggregate_versions WHERE id = ?').get(result.lastInsertRowid);
}

export function countAggregateVersionRows(aggregateId) {
  return db
    .prepare('SELECT COUNT(*) AS count FROM aggregate_versions WHERE aggregate_id = ?')
    .get(aggregateId);
}

export function listAggregateVersionRows(aggregateId, limit, offset) {
  return db
    .prepare(
      `SELECT * FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC
        LIMIT ? OFFSET ?`,
    )
    .all(aggregateId, limit, offset);
}

export function findAggregateVersionRow(versionId, aggregateId) {
  return db
    .prepare('SELECT * FROM aggregate_versions WHERE id = ? AND aggregate_id = ?')
    .get(versionId, aggregateId);
}

export function listAggregateVersionRowsForDiff(aggregateId) {
  return db
    .prepare(
      `SELECT * FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC`,
    )
    .all(aggregateId);
}

export function listAggregateVersionRowsForCleanup(aggregateId) {
  return db
    .prepare(
      `SELECT id, version_no, created_at FROM aggregate_versions
        WHERE aggregate_id = ?
        ORDER BY version_no DESC`,
    )
    .all(aggregateId);
}

// 单批删除的完整事务：BEGIN IMMEDIATE → DELETE → COMMIT，异常 ROLLBACK 后 rethrow。
export function deleteAggregateVersionRowsByIds(ids) {
  const placeholders = ids.map(() => '?').join(',');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db
      .prepare(`DELETE FROM aggregate_versions WHERE id IN (${placeholders})`)
      .run(...ids);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已结束 */
    }
    throw err;
  }
}

export function listAggregateVersionAggregateIds() {
  return db.prepare('SELECT DISTINCT aggregate_id FROM aggregate_versions').all();
}
