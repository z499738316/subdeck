/* B3b aggregates 版本表行访问（aggregate_versions）：参数绑定、静态 SQL。 */
import type { PlatformDatabase } from '../../../types/db.js';
import type {
  AggregateVersionInsert,
  AggregateVersionRow,
  VersionCleanupRow,
} from './repository-data.js';

function findAggregateVersionRow(
  db: PlatformDatabase,
  id: unknown,
  aggregateId: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare('SELECT * FROM aggregate_versions WHERE id = ? AND aggregate_id = ?')
      .get(Number(id), Number(aggregateId)) as AggregateVersionRow) || null
  );
}

function findAggregateVersionByHash(
  db: PlatformDatabase,
  aggregateId: unknown,
  hash: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare(
        'SELECT * FROM aggregate_versions WHERE aggregate_id = ? AND content_hash = ? ORDER BY version_no DESC LIMIT 1',
      )
      .get(Number(aggregateId), String(hash)) as AggregateVersionRow) || null
  );
}

function findLatestAggregateVersion(
  db: PlatformDatabase,
  aggregateId: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare(
        'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT 1',
      )
      .get(Number(aggregateId)) as AggregateVersionRow) || null
  );
}

function findPreviousAggregateVersion(
  db: PlatformDatabase,
  aggregateId: unknown,
  versionNo: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare(
        `SELECT * FROM aggregate_versions
          WHERE aggregate_id = ? AND version_no < ? ORDER BY version_no DESC LIMIT 1`,
      )
      .get(Number(aggregateId), Number(versionNo)) as AggregateVersionRow) || null
  );
}

function findSecondLatestAggregateVersion(
  db: PlatformDatabase,
  aggregateId: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare(
        `SELECT * FROM aggregate_versions
          WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT 1 OFFSET 1`,
      )
      .get(Number(aggregateId)) as AggregateVersionRow) || null
  );
}

function insertAggregateVersion(
  db: PlatformDatabase,
  row: AggregateVersionInsert,
): AggregateVersionRow {
  const result = db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json, restored_from_version_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(row.aggregateId),
      Number(row.versionNo),
      row.createdAt,
      row.actor || '',
      row.source,
      Number(row.contentBytes) || 0,
      row.contentHash,
      JSON.stringify(row.summary || {}),
      JSON.stringify(row.configJson || {}),
      row.restoredFromVersionNo ?? null,
    );
  return db
    .prepare('SELECT * FROM aggregate_versions WHERE id = ?')
    .get(result.lastInsertRowid) as AggregateVersionRow;
}

function listAggregateVersionRows(
  db: PlatformDatabase,
  aggregateId: unknown,
  limit: unknown,
  offset: unknown,
): AggregateVersionRow[] {
  return db
    .prepare(
      'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?',
    )
    .all(Number(aggregateId), Number(limit), Number(offset)) as AggregateVersionRow[];
}

function countAggregateVersions(db: PlatformDatabase, aggregateId: unknown): number {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM aggregate_versions WHERE aggregate_id = ?')
        .get(Number(aggregateId)) as { n?: number } | undefined
    )?.n || 0,
  );
}

function listAggregateVersionRowsForCurrent(
  db: PlatformDatabase,
  aggregateId: unknown,
): Array<{ id: number; version_no: number; config_json: string }> {
  return db
    .prepare(
      'SELECT id, version_no, config_json FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC',
    )
    .all(Number(aggregateId)) as Array<{ id: number; version_no: number; config_json: string }>;
}

function listAggregateVersionRowsForCleanup(
  db: PlatformDatabase,
  aggregateId: unknown,
): VersionCleanupRow[] {
  return db
    .prepare(
      'SELECT id, version_no, created_at FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC',
    )
    .all(Number(aggregateId)) as VersionCleanupRow[];
}

function deleteAggregateVersionRows(db: PlatformDatabase, ids: number[]) {
  if (!ids.length) return { changes: 0 };
  const placeholders = ids.map(() => '?').join(',');
  return db.prepare(`DELETE FROM aggregate_versions WHERE id IN (${placeholders})`).run(...ids);
}

function deleteAggregateVersionsForAggregate(db: PlatformDatabase, aggregateId: unknown) {
  return db
    .prepare('DELETE FROM aggregate_versions WHERE aggregate_id = ?')
    .run(Number(aggregateId));
}

export function versionRowFns(db: PlatformDatabase) {
  return {
    findAggregateVersionRow: (id: unknown, aggregateId: unknown) =>
      findAggregateVersionRow(db, id, aggregateId),
    findAggregateVersionByHash: (aggregateId: unknown, hash: unknown) =>
      findAggregateVersionByHash(db, aggregateId, hash),
    findLatestAggregateVersion: (aggregateId: unknown) =>
      findLatestAggregateVersion(db, aggregateId),
    findPreviousAggregateVersion: (aggregateId: unknown, versionNo: unknown) =>
      findPreviousAggregateVersion(db, aggregateId, versionNo),
    findSecondLatestAggregateVersion: (aggregateId: unknown) =>
      findSecondLatestAggregateVersion(db, aggregateId),
    insertAggregateVersion: (row: AggregateVersionInsert) => insertAggregateVersion(db, row),
    listAggregateVersionRows: (aggregateId: unknown, limit: unknown, offset: unknown) =>
      listAggregateVersionRows(db, aggregateId, limit, offset),
    countAggregateVersions: (aggregateId: unknown) => countAggregateVersions(db, aggregateId),
    listAggregateVersionRowsForCurrent: (aggregateId: unknown) =>
      listAggregateVersionRowsForCurrent(db, aggregateId),
    listAggregateVersionRowsForCleanup: (aggregateId: unknown) =>
      listAggregateVersionRowsForCleanup(db, aggregateId),
    deleteAggregateVersionRows: (ids: number[]) => deleteAggregateVersionRows(db, ids),
    deleteAggregateVersionsForAggregate: (aggregateId: unknown) =>
      deleteAggregateVersionsForAggregate(db, aggregateId),
  };
}
