/*
 * 订阅节点统计存储（4.9.0）：只读写计数摘要与成员序列指纹。
 * 所有 SQL 参数化；不保存节点名/服务器/端口/凭据/路径/完整节点/身份哈希。
 */
import { parseJson } from '../repository.js';

export const NODE_STATS_FORMATS = Object.freeze(['mihomo', 'singbox']);
export const NODE_STATS_RETENTION = 30;

const POINT_COLUMNS = `id, aggregate_id, format, member_sequence, stats_at, node_count,
  dedupe_count, duplicate_count, protocol_counts, region_counts, partial, unchanged, repeat_count`;

function rowToPoint(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    aggregateId: Number(row.aggregate_id),
    format: String(row.format),
    memberSequence: String(row.member_sequence),
    statsAt: String(row.stats_at),
    nodeCount: Number(row.node_count),
    dedupeCount: Number(row.dedupe_count),
    duplicateCount: Number(row.duplicate_count),
    protocolCounts: parseJson(row.protocol_counts, {}),
    regionCounts: parseJson(row.region_counts, {}),
    partial: Boolean(row.partial),
    unchanged: Boolean(row.unchanged),
    repeatCount: Number(row.repeat_count) || 0,
  };
}

function latestForFormat(db, aggregateId, format) {
  const row = db
    .prepare(
      `SELECT ${POINT_COLUMNS} FROM subscription_node_stats
        WHERE aggregate_id = ? AND format = ?
        ORDER BY stats_at DESC, id DESC LIMIT 1`,
    )
    .get(Number(aggregateId), String(format));
  return rowToPoint(row);
}

function latestAnyFormat(db, aggregateId) {
  const row = db
    .prepare(
      `SELECT ${POINT_COLUMNS} FROM subscription_node_stats
        WHERE aggregate_id = ?
        ORDER BY stats_at DESC,
                 CASE format WHEN 'mihomo' THEN 0 ELSE 1 END,
                 id DESC LIMIT 1`,
    )
    .get(Number(aggregateId));
  return rowToPoint(row);
}

function previousPoint(db, point) {
  const row = db
    .prepare(
      `SELECT ${POINT_COLUMNS} FROM subscription_node_stats
        WHERE aggregate_id = ? AND format = ? AND member_sequence = ?
          AND (stats_at < ? OR (stats_at = ? AND id < ?))
        ORDER BY stats_at DESC, id DESC LIMIT 1`,
    )
    .get(
      Number(point.aggregateId),
      String(point.format),
      String(point.memberSequence),
      String(point.statsAt),
      String(point.statsAt),
      Number(point.id),
    );
  return rowToPoint(row);
}

function seriesPoints(db, point, limit = NODE_STATS_RETENTION) {
  return db
    .prepare(
      `SELECT ${POINT_COLUMNS} FROM subscription_node_stats
        WHERE aggregate_id = ? AND format = ? AND member_sequence = ?
        ORDER BY stats_at ASC, id ASC LIMIT ?`,
    )
    .all(
      Number(point.aggregateId),
      String(point.format),
      String(point.memberSequence),
      Number(limit),
    )
    .map(rowToPoint);
}

function insertPoint(db, point) {
  const result = db
    .prepare(
      `INSERT INTO subscription_node_stats
        (aggregate_id, format, member_sequence, stats_at, node_count, dedupe_count,
         duplicate_count, protocol_counts, region_counts, partial, unchanged, repeat_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(point.aggregateId),
      String(point.format),
      String(point.memberSequence),
      String(point.statsAt),
      Number(point.nodeCount),
      Number(point.dedupeCount),
      Number(point.duplicateCount),
      JSON.stringify(point.protocolCounts || {}),
      JSON.stringify(point.regionCounts || {}),
      point.partial ? 1 : 0,
      point.unchanged ? 1 : 0,
      Number(point.repeatCount) || 0,
    );
  return Number(result.lastInsertRowid);
}

function touchPoint(db, point, statsAt, repeatCount) {
  db.prepare(
    `UPDATE subscription_node_stats
        SET stats_at = ?, unchanged = 1, repeat_count = ?
      WHERE id = ?`,
  ).run(String(statsAt), Number(repeatCount), Number(point.id));
}

function prunePoints(db, aggregateId, format, retention = NODE_STATS_RETENTION) {
  db.prepare(
    `DELETE FROM subscription_node_stats
      WHERE aggregate_id = ? AND format = ? AND id NOT IN (
        SELECT id FROM subscription_node_stats
         WHERE aggregate_id = ? AND format = ?
         ORDER BY stats_at DESC, id DESC LIMIT ?
      )`,
  ).run(
    Number(aggregateId),
    String(format),
    Number(aggregateId),
    String(format),
    Number(retention),
  );
}

function stateRow(db, aggregateId, format) {
  return (
    db
      .prepare('SELECT * FROM subscription_node_stats_state WHERE aggregate_id = ? AND format = ?')
      .get(Number(aggregateId), String(format)) || null
  );
}

function failureOf(row) {
  if (!row?.last_failure) return null;
  return { category: String(row.last_failure), at: String(row.last_attempt_at || '') };
}

function recordFailure(db, { aggregateId, format, category, at }) {
  db.prepare(
    `INSERT INTO subscription_node_stats_state
       (aggregate_id, format, last_attempt_at, last_failure)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       last_failure = excluded.last_failure`,
  ).run(Number(aggregateId), String(format), String(at), String(category));
}

function clearFailure(db, aggregateId, format, at) {
  db.prepare(
    `INSERT INTO subscription_node_stats_state
       (aggregate_id, format, last_attempt_at, last_failure)
     VALUES (?, ?, ?, NULL)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       last_failure = NULL`,
  ).run(Number(aggregateId), String(format), String(at));
}

function memberEpoch(db, aggregateId, format) {
  const row = db
    .prepare(
      'SELECT member_epoch FROM subscription_node_stats_state WHERE aggregate_id = ? AND format = ?',
    )
    .get(Number(aggregateId), String(format));
  return Number(row?.member_epoch) || 0;
}

/** 删除被引用代理订阅：两种受支持格式的成员序列同时换代（旧统计保留）。 */
function bumpMemberEpoch(db, aggregateId) {
  const statement = db.prepare(
    `INSERT INTO subscription_node_stats_state (aggregate_id, format, member_epoch)
     VALUES (?, ?, 1)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET member_epoch = member_epoch + 1`,
  );
  for (const format of NODE_STATS_FORMATS) statement.run(Number(aggregateId), format);
}

function lastNotifiedAt(db, aggregateId) {
  const row = db
    .prepare(
      `SELECT MAX(last_notified_at) AS last FROM subscription_node_stats_state
        WHERE aggregate_id = ?`,
    )
    .get(Number(aggregateId));
  return row?.last ? String(row.last) : '';
}

function markNotified(db, { aggregateId, format, at }) {
  db.prepare(
    `INSERT INTO subscription_node_stats_state
       (aggregate_id, format, last_attempt_at, last_notified_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET
       last_notified_at = excluded.last_notified_at`,
  ).run(Number(aggregateId), String(format), String(at), String(at));
}

export function createNodeStatsRepository(db) {
  if (!db) throw new Error('createNodeStatsRepository 需要 db');
  return {
    latestForFormat: (aggregateId, format) => latestForFormat(db, aggregateId, format),
    latestAnyFormat: (aggregateId) => latestAnyFormat(db, aggregateId),
    previousPoint: (point) => previousPoint(db, point),
    seriesPoints: (point, limit) => seriesPoints(db, point, limit),
    insertPoint: (point) => insertPoint(db, point),
    touchPoint: (point, statsAt, repeatCount) => touchPoint(db, point, statsAt, repeatCount),
    prunePoints: (aggregateId, format, retention) =>
      prunePoints(db, aggregateId, format, retention),
    failureOf: (aggregateId, format) => failureOf(stateRow(db, aggregateId, format)),
    recordFailure: (input) => recordFailure(db, input),
    clearFailure: (aggregateId, format, at) => clearFailure(db, aggregateId, format, at),
    memberEpoch: (aggregateId, format) => memberEpoch(db, aggregateId, format),
    bumpMemberEpoch: (aggregateId) => bumpMemberEpoch(db, aggregateId),
    lastNotifiedAt: (aggregateId) => lastNotifiedAt(db, aggregateId),
    markNotified: (input) => markNotified(db, input),
  };
}
