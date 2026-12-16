/* B3b aggregates profile 版本历史（config_json 快照，不含 token/URL）。 */
import { HttpError } from '../../../infra/errors.js';
import type {
  AggregateVersionInsert,
  AggregateVersionRow,
  VersionCleanupRow,
} from './repository-data.js';
import type { InternalAggregate } from './views.js';
import type { AggregateRow } from './repository.js';
import type { PlatformDatabase } from '../../../types/db.js';

export const AGGREGATE_VERSION_NOTE =
  '版本只保存整包配置快照，不含访问密钥；恢复后会按当前成员重新生成。';
const CLEANUP_BATCH_SIZE = 500;

interface VersionMetaOptions {
  currentHash?: string;
  currentVersionNo?: number | null;
}

interface VersionRecordOptions {
  source?: string;
  actor?: string;
  previousConfig?: unknown;
  restoredFromVersionNo?: unknown;
}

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

function listAggregateVersionRowsForDiff(
  db: PlatformDatabase,
  aggregateId: unknown,
): AggregateVersionRow[] {
  return db
    .prepare('SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC')
    .all(Number(aggregateId)) as AggregateVersionRow[];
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

export function versionRowFns(db: PlatformDatabase) {
  return {
    findAggregateVersionRow: (id: unknown, aggregateId: unknown) =>
      findAggregateVersionRow(db, id, aggregateId),
    findAggregateVersionByHash: (aggregateId: unknown, hash: unknown) =>
      findAggregateVersionByHash(db, aggregateId, hash),
    findLatestAggregateVersion: (aggregateId: unknown) =>
      findLatestAggregateVersion(db, aggregateId),
    insertAggregateVersion: (row: AggregateVersionInsert) => insertAggregateVersion(db, row),
    listAggregateVersionRows: (aggregateId: unknown, limit: unknown, offset: unknown) =>
      listAggregateVersionRows(db, aggregateId, limit, offset),
    countAggregateVersions: (aggregateId: unknown) => countAggregateVersions(db, aggregateId),
    listAggregateVersionRowsForDiff: (aggregateId: unknown) =>
      listAggregateVersionRowsForDiff(db, aggregateId),
    listAggregateVersionRowsForCleanup: (aggregateId: unknown) =>
      listAggregateVersionRowsForCleanup(db, aggregateId),
    deleteAggregateVersionRows: (ids: number[]) => deleteAggregateVersionRows(db, ids),
  };
}

interface VersionRetention {
  count?: unknown;
  days?: unknown;
}

interface VersionContent {
  normalizeProfileConfig(raw: unknown, options?: unknown): { config: unknown };
  profileVersionHash(config: unknown): string;
  profileVersionText(config: unknown): string;
  summarizeProfileVersion(previous: unknown, next: unknown): unknown;
}

interface VersionRepository {
  findAggregateVersionByHash(aggregateId: unknown, hash: unknown): AggregateVersionRow | null;
  findAggregateVersionRow(id: unknown, aggregateId: unknown): AggregateVersionRow | null;
  findLatestAggregateVersion(aggregateId: unknown): AggregateVersionRow | null;
  insertAggregateVersion(row: AggregateVersionInsert): AggregateVersionRow;
  listAggregateVersionRows(
    aggregateId: unknown,
    limit: unknown,
    offset: unknown,
  ): AggregateVersionRow[];
  countAggregateVersions(aggregateId: unknown): number;
  listAggregateVersionRowsForDiff(aggregateId: unknown): AggregateVersionRow[];
  listAggregateVersionRowsForCleanup(aggregateId: unknown): VersionCleanupRow[];
  deleteAggregateVersionRows(ids: number[]): { changes?: number | bigint };
  updateConfigCas(
    id: unknown,
    expectedRevision: unknown,
    config: unknown,
    now: string,
  ): { changes?: number | bigint };
  findRowById(id: unknown): AggregateRow | null;
}

interface VersionStoreDeps {
  repository: VersionRepository;
  content: VersionContent;
  clock?: () => number;
  readRetention: () => VersionRetention;
}

interface VersionStoreContext {
  repository: VersionRepository;
  content: VersionContent;
  clock: () => number;
  readRetention: () => VersionRetention;
}

function parseJson(value: string | null | undefined, fallback: unknown) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function versionMeta(
  row: AggregateVersionRow,
  { currentHash = '', currentVersionNo = null }: VersionMetaOptions = {},
) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash || '',
    summary: parseJson(row.summary, {}),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    isCurrent:
      currentVersionNo !== null
        ? Number(row.version_no) === Number(currentVersionNo)
        : Boolean(currentHash && row.content_hash === currentHash),
  };
}

function versionMetaForDiff(row: AggregateVersionRow) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash || '',
  };
}

function normalizedConfig(ctx: VersionStoreContext, aggregate: InternalAggregate): unknown {
  return ctx.content.normalizeProfileConfig(aggregate?.config || {}, { strict: false }).config;
}

function currentVersion(ctx: VersionStoreContext, aggregate: InternalAggregate) {
  const hash = ctx.content.profileVersionHash(normalizedConfig(ctx, aggregate));
  return { row: ctx.repository.findAggregateVersionByHash(aggregate.id, hash), hash };
}

function cleanup(ctx: VersionStoreContext, aggregateId: unknown): number {
  const retention = ctx.readRetention();
  const count = Math.max(1, Number(retention?.count) || 50);
  const days = Math.max(1, Number(retention?.days) || 180);
  const cutoff = new Date(ctx.clock() - days * 86400_000).toISOString();
  const rows = ctx.repository.listAggregateVersionRowsForCleanup(aggregateId);
  const removeIds: number[] = [];
  rows.forEach((row, index) => {
    if (index === 0) return;
    if (index >= count || row.created_at < cutoff) removeIds.push(Number(row.id));
  });
  let removed = 0;
  for (let offset = 0; offset < removeIds.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = removeIds.slice(offset, offset + CLEANUP_BATCH_SIZE);
    if (batch.length)
      removed += Number(ctx.repository.deleteAggregateVersionRows(batch).changes) || 0;
  }
  return removed;
}

interface VersionRecordResult {
  created: boolean;
  version?: ReturnType<typeof versionMeta>;
  skipped?: string;
  warning?: string;
}

function record(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  options: VersionRecordOptions = {},
): VersionRecordResult {
  const source = options.source || 'manual';
  const config = normalizedConfig(ctx, aggregate);
  const text = ctx.content.profileVersionText(config);
  const hash = ctx.content.profileVersionHash(config);
  const latest = ctx.repository.findLatestAggregateVersion(aggregate.id);
  if (source !== 'restore' && latest && latest.content_hash === hash) {
    return { created: false, skipped: 'unchanged' };
  }
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const previous = options.previousConfig
    ? ctx.content.normalizeProfileConfig(options.previousConfig, { strict: false }).config
    : latest
      ? parseJson(latest.config_json, null)
      : null;
  const row = ctx.repository.insertAggregateVersion({
    aggregateId: aggregate.id,
    versionNo,
    createdAt: new Date(ctx.clock()).toISOString(),
    actor: options.actor || 'admin',
    source: source === 'restore' ? 'restore' : 'manual',
    contentBytes: Buffer.byteLength(text, 'utf8'),
    contentHash: hash,
    summary: ctx.content.summarizeProfileVersion(previous, config),
    configJson: config,
    restoredFromVersionNo:
      source === 'restore' && options.restoredFromVersionNo
        ? Number(options.restoredFromVersionNo)
        : null,
  });
  return { created: true, version: versionMeta(row, { currentHash: hash }) };
}

function recordSafe(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  options: VersionRecordOptions = {},
): VersionRecordResult {
  try {
    const result = record(ctx, aggregate, options);
    if (result.created) {
      try {
        cleanup(ctx, aggregate.id);
      } catch {
        /* 清理失败不影响保存 */
      }
    }
    return result;
  } catch {
    return { created: false, skipped: 'failed', warning: '本次保存未生成版本' };
  }
}

function list(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  { page, pageSize }: { page: number; pageSize: number },
) {
  const total = ctx.repository.countAggregateVersions(aggregate.id);
  const rows = ctx.repository.listAggregateVersionRows(
    aggregate.id,
    pageSize,
    (page - 1) * pageSize,
  );
  const current = currentVersion(ctx, aggregate);
  const currentVersionNo = current.row ? Number(current.row.version_no) : null;
  return {
    rows,
    total,
    currentVersionId: current.row ? Number(current.row.id) : null,
    currentVersionNo,
    items: rows.map((row) => versionMeta(row, { currentHash: current.hash, currentVersionNo })),
  };
}

function findRow(rows: AggregateVersionRow[], id: unknown): AggregateVersionRow | null {
  return rows.find((row) => Number(row.id) === Number(id)) || null;
}

function diff(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  fromId: unknown,
  toId: unknown,
) {
  const rows = ctx.repository.listAggregateVersionRowsForDiff(aggregate.id);
  if (!rows.length) {
    return {
      identical: true,
      from: null,
      to: null,
      fromText: '',
      toText: '',
      summary: { changed: [] },
      redaction: true,
      note: AGGREGATE_VERSION_NOTE,
    };
  }
  const toRow = toId === undefined || toId === null ? rows[0] : findRow(rows, toId);
  if (!toRow) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const fromRow =
    fromId === undefined || fromId === null
      ? rows.find((row) => Number(row.id) !== Number(toRow.id)) || null
      : findRow(rows, fromId);
  if (fromId !== undefined && fromId !== null && !fromRow) {
    throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  }
  if (fromRow && Number(fromRow.version_no) >= Number(toRow.version_no)) {
    throw new HttpError(422, '请选择两个不同版本，且旧版本在前', { code: 'invalid_range' });
  }
  const fromConfig = fromRow ? parseJson(fromRow.config_json, {}) : {};
  const toConfig = parseJson(toRow.config_json, {});
  const fromText = fromRow ? ctx.content.profileVersionText(fromConfig) : '';
  const toText = ctx.content.profileVersionText(toConfig);
  return {
    identical: fromText === toText,
    from: fromRow ? versionMetaForDiff(fromRow) : null,
    to: versionMetaForDiff(toRow),
    fromText,
    toText,
    summary: ctx.content.summarizeProfileVersion(fromConfig, toConfig),
    redaction: true,
    note: AGGREGATE_VERSION_NOTE,
  };
}

function restore(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  versionId: unknown,
  expectedRevision: unknown,
) {
  const row = ctx.repository.findAggregateVersionRow(versionId, aggregate.id);
  if (!row) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const config = parseJson(row.config_json, null);
  if (!config || typeof config !== 'object') {
    throw new HttpError(422, '版本配置损坏，无法恢复', { code: 'payload_invalid' });
  }
  const currentHash = ctx.content.profileVersionHash(normalizedConfig(ctx, aggregate));
  const targetHash = ctx.content.profileVersionHash(config);
  if (currentHash === targetHash) {
    throw new HttpError(409, '该版本与当前内容一致，无需恢复', { code: 'no_change' });
  }
  const result = ctx.repository.updateConfigCas(
    aggregate.id,
    expectedRevision,
    config,
    new Date(ctx.clock()).toISOString(),
  );
  if (Number(result.changes || 0) !== 1) {
    return {
      conflict: true,
      currentRevision: Number(ctx.repository.findRowById(aggregate.id)?.revision || 0),
    };
  }
  return {
    updated: ctx.repository.findRowById(aggregate.id),
    row,
    versionNo: Number(row.version_no),
  };
}

export function createProfileVersionStore({
  repository,
  content,
  clock = Date.now,
  readRetention,
}: VersionStoreDeps) {
  const ctx: VersionStoreContext = { repository, content, clock, readRetention };
  return {
    AGGREGATE_VERSION_NOTE,
    normalizedConfig: (...args: [aggregate: InternalAggregate]) => normalizedConfig(ctx, ...args),
    currentVersion: (...args: [aggregate: InternalAggregate]) => currentVersion(ctx, ...args),
    record: (...args: [aggregate: InternalAggregate, options?: VersionRecordOptions]) =>
      record(ctx, ...args),
    recordSafe: (...args: [aggregate: InternalAggregate, options?: VersionRecordOptions]) =>
      recordSafe(ctx, ...args),
    list: (...args: [aggregate: InternalAggregate, options: { page: number; pageSize: number }]) =>
      list(ctx, ...args),
    diff: (...args: [aggregate: InternalAggregate, fromId: unknown, toId: unknown]) =>
      diff(ctx, ...args),
    restore: (
      ...args: [aggregate: InternalAggregate, versionId: unknown, expectedRevision: unknown]
    ) => restore(ctx, ...args),
    cleanup: (...args: [aggregateId: unknown]) => cleanup(ctx, ...args),
  };
}
