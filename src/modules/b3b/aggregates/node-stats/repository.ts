/*
 * 订阅节点统计存储（4.9.0）：只读写计数摘要与成员序列指纹。
 * 所有 SQL 参数化；不保存节点名/服务器/端口/凭据/路径/完整节点/身份哈希。
 */
import { parseJson } from '../repository.js';
import type { PlatformDatabase, SqlRow } from '../../../../types/db.js';

export const NODE_STATS_FORMATS: readonly string[] = Object.freeze(['mihomo', 'singbox']);
export const NODE_STATS_RETENTION = 30;

const POINT_COLUMNS = `id, aggregate_id, format, member_sequence, stats_at, node_count,
  dedupe_count, duplicate_count, protocol_counts, region_counts, partial, unchanged, repeat_count`;

interface StatsPointRow extends SqlRow {
  id: number;
  aggregate_id: number;
  format: string;
  member_sequence: string;
  stats_at: string;
  node_count: number;
  dedupe_count: number;
  duplicate_count: number;
  protocol_counts: string | null;
  region_counts: string | null;
  partial: number;
  unchanged: number;
  repeat_count: number;
}

interface StatsStateRow extends SqlRow {
  member_epoch: number;
  last_failure: string | null;
  last_attempt_at: string | null;
  last_notified_at: string | null;
}

export interface NodeStatsPoint {
  id: number;
  aggregateId: number;
  format: string;
  memberSequence: string;
  statsAt: string;
  nodeCount: number;
  dedupeCount: number;
  duplicateCount: number;
  protocolCounts: Record<string, unknown>;
  regionCounts: Record<string, unknown>;
  partial: boolean;
  unchanged: boolean;
  repeatCount: number;
  [key: string]: unknown;
}

export interface NodeStatsPointInput {
  id?: unknown;
  aggregateId?: unknown;
  format?: unknown;
  memberSequence?: unknown;
  statsAt?: unknown;
  nodeCount?: unknown;
  dedupeCount?: unknown;
  duplicateCount?: unknown;
  protocolCounts?: unknown;
  regionCounts?: unknown;
  partial?: unknown;
  unchanged?: unknown;
  repeatCount?: unknown;
}

export interface NodeStatsFailureInput {
  aggregateId?: unknown;
  format?: unknown;
  category?: unknown;
  at?: unknown;
}

export interface NodeStatsNotifyInput {
  aggregateId?: unknown;
  format?: unknown;
  at?: unknown;
}

function rowToPoint(row: StatsPointRow | null | undefined): NodeStatsPoint | null {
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

function latestForFormat(
  db: PlatformDatabase,
  aggregateId: unknown,
  format: unknown,
): NodeStatsPoint | null {
  const row = db
    .prepare(
      `SELECT ${POINT_COLUMNS} FROM subscription_node_stats
        WHERE aggregate_id = ? AND format = ?
        ORDER BY stats_at DESC, id DESC LIMIT 1`,
    )
    .get(Number(aggregateId), String(format)) as StatsPointRow | undefined;
  return rowToPoint(row);
}

function latestAnyFormat(db: PlatformDatabase, aggregateId: unknown): NodeStatsPoint | null {
  const row = db
    .prepare(
      `SELECT ${POINT_COLUMNS} FROM subscription_node_stats
        WHERE aggregate_id = ?
        ORDER BY stats_at DESC,
                 CASE format WHEN 'mihomo' THEN 0 ELSE 1 END,
                 id DESC LIMIT 1`,
    )
    .get(Number(aggregateId)) as StatsPointRow | undefined;
  return rowToPoint(row);
}

function previousPoint(db: PlatformDatabase, point: NodeStatsPointInput): NodeStatsPoint | null {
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
    ) as StatsPointRow | undefined;
  return rowToPoint(row);
}

function seriesPoints(
  db: PlatformDatabase,
  point: NodeStatsPointInput,
  limit: unknown = NODE_STATS_RETENTION,
): NodeStatsPoint[] {
  return (
    db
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
      ) as StatsPointRow[]
  )
    .map(rowToPoint)
    .filter((point): point is NodeStatsPoint => point !== null);
}

function insertPoint(db: PlatformDatabase, point: NodeStatsPointInput): number {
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

function touchPoint(
  db: PlatformDatabase,
  point: NodeStatsPointInput,
  statsAt: unknown,
  repeatCount: unknown,
): void {
  db.prepare(
    `UPDATE subscription_node_stats
        SET stats_at = ?, unchanged = 1, repeat_count = ?
      WHERE id = ?`,
  ).run(String(statsAt), Number(repeatCount), Number(point.id));
}

function prunePoints(
  db: PlatformDatabase,
  aggregateId: unknown,
  format: unknown,
  retention: unknown = NODE_STATS_RETENTION,
): void {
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

function stateRow(
  db: PlatformDatabase,
  aggregateId: unknown,
  format: unknown,
): StatsStateRow | null {
  return (
    (db
      .prepare('SELECT * FROM subscription_node_stats_state WHERE aggregate_id = ? AND format = ?')
      .get(Number(aggregateId), String(format)) as StatsStateRow | undefined) || null
  );
}

function failureOf(row: StatsStateRow | null | undefined): { category: string; at: string } | null {
  if (!row?.last_failure) return null;
  return { category: String(row.last_failure), at: String(row.last_attempt_at || '') };
}

function recordFailure(
  db: PlatformDatabase,
  { aggregateId, format, category, at }: NodeStatsFailureInput,
): void {
  db.prepare(
    `INSERT INTO subscription_node_stats_state
       (aggregate_id, format, last_attempt_at, last_failure)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       last_failure = excluded.last_failure`,
  ).run(Number(aggregateId), String(format), String(at), String(category));
}

function clearFailure(
  db: PlatformDatabase,
  aggregateId: unknown,
  format: unknown,
  at: unknown,
): void {
  db.prepare(
    `INSERT INTO subscription_node_stats_state
       (aggregate_id, format, last_attempt_at, last_failure)
     VALUES (?, ?, ?, NULL)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       last_failure = NULL`,
  ).run(Number(aggregateId), String(format), String(at));
}

function memberEpoch(db: PlatformDatabase, aggregateId: unknown, format: unknown): number {
  const row = db
    .prepare(
      'SELECT member_epoch FROM subscription_node_stats_state WHERE aggregate_id = ? AND format = ?',
    )
    .get(Number(aggregateId), String(format)) as { member_epoch?: unknown } | undefined;
  return Number(row?.member_epoch) || 0;
}

/** 删除被引用代理订阅：两种受支持格式的成员序列同时换代（旧统计保留）。 */
function bumpMemberEpoch(db: PlatformDatabase, aggregateId: unknown): void {
  const statement = db.prepare(
    `INSERT INTO subscription_node_stats_state (aggregate_id, format, member_epoch)
     VALUES (?, ?, 1)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET member_epoch = member_epoch + 1`,
  );
  for (const format of NODE_STATS_FORMATS) statement.run(Number(aggregateId), format);
}

function lastNotifiedAt(db: PlatformDatabase, aggregateId: unknown): string {
  const row = db
    .prepare(
      `SELECT MAX(last_notified_at) AS last FROM subscription_node_stats_state
        WHERE aggregate_id = ?`,
    )
    .get(Number(aggregateId)) as { last?: unknown } | undefined;
  return row?.last ? String(row.last) : '';
}

function markNotified(
  db: PlatformDatabase,
  { aggregateId, format, at }: NodeStatsNotifyInput,
): void {
  db.prepare(
    `INSERT INTO subscription_node_stats_state
       (aggregate_id, format, last_attempt_at, last_notified_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregate_id, format) DO UPDATE SET
       last_notified_at = excluded.last_notified_at`,
  ).run(Number(aggregateId), String(format), String(at), String(at));
}

export function createNodeStatsRepository(db: PlatformDatabase) {
  if (!db) throw new Error('createNodeStatsRepository 需要 db');
  return {
    latestForFormat: (aggregateId: unknown, format: unknown) =>
      latestForFormat(db, aggregateId, format),
    latestAnyFormat: (aggregateId: unknown) => latestAnyFormat(db, aggregateId),
    previousPoint: (point: NodeStatsPointInput) => previousPoint(db, point),
    seriesPoints: (point: NodeStatsPointInput, limit?: unknown) => seriesPoints(db, point, limit),
    insertPoint: (point: NodeStatsPointInput) => insertPoint(db, point),
    touchPoint: (point: NodeStatsPointInput, statsAt: unknown, repeatCount: unknown) =>
      touchPoint(db, point, statsAt, repeatCount),
    prunePoints: (aggregateId: unknown, format: unknown, retention?: unknown) =>
      prunePoints(db, aggregateId, format, retention),
    failureOf: (aggregateId: unknown, format: unknown) =>
      failureOf(stateRow(db, aggregateId, format)),
    recordFailure: (input: NodeStatsFailureInput) => recordFailure(db, input),
    clearFailure: (aggregateId: unknown, format: unknown, at: unknown) =>
      clearFailure(db, aggregateId, format, at),
    memberEpoch: (aggregateId: unknown, format: unknown) => memberEpoch(db, aggregateId, format),
    bumpMemberEpoch: (aggregateId: unknown) => bumpMemberEpoch(db, aggregateId),
    lastNotifiedAt: (aggregateId: unknown) => lastNotifiedAt(db, aggregateId),
    markNotified: (input: NodeStatsNotifyInput) => markNotified(db, input),
  };
}
