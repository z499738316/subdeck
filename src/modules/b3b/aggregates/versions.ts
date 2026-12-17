/*
 * B3b aggregates 版本历史（7 类普通聚合复用 aggregate_versions）：
 * 脱敏快照、生成/去重/保留、列表/详情/diff 与 CAS 事务恢复。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import {
  isOmittedSnapshot,
  omittedSnapshotStub,
  VERSION_SNAPSHOT_MAX_BYTES,
} from '../../../shared/version-redaction.js';
import type {
  AggregateVersionInsert,
  AggregateVersionRow,
  VersionCleanupRow,
} from './repository-data.js';
import type { AggregateRow, AggregateSnapshotWriteValue } from './repository.js';
import type { InternalAggregate } from './views.js';
import {
  AGGREGATE_VERSION_NOTE,
  buildAggregateSnapshot,
  projectStoredSnapshot,
  summarizeAggregateVersion,
  truncateVersionText,
  versionContentFormat,
  versionTextMeta,
} from './version-content.js';
import type { SnapshotAggregate, SnapshotNormalizer, VersionSnapshot } from './version-content.js';
import { restoreTransaction } from './version-restore.js';
import type { RestoreOutcome } from './version-restore.js';

export { AGGREGATE_VERSION_NOTE };
export const OMITTED_VERSION_NOTE =
  '版本快照超过 1 MB 上限，未保存完整快照（仅保留内容哈希与大小），无法恢复。';

const CLEANUP_BATCH_SIZE = 500;
const INVALID_RANGE_MESSAGE = '请选择两个不同版本，且旧版本在前';
const logger = moduleLogger('aggregate-versions');

interface CurrentVersionInfo {
  hash: string;
  rowId: number | null;
  versionNo: number | null;
}

interface VersionMetaOptions {
  currentHash?: string;
  currentVersionId?: number | null;
  currentVersionNo?: number | null;
}

interface VersionRecordOptions {
  source?: string;
  actor?: string;
  previousAggregate?: SnapshotAggregate | null;
  previousSnapshot?: unknown;
  restoredFromVersionNo?: unknown;
}

function parseJson(value: string | null | undefined, fallback: unknown) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

interface VersionRetention {
  count?: unknown;
  days?: unknown;
}

interface VersionContent {
  normalizeProfileConfig(raw: unknown, options?: unknown): { config: unknown };
}

interface VersionRepository {
  findAggregateVersionByHash(aggregateId: unknown, hash: unknown): AggregateVersionRow | null;
  findAggregateVersionRow(id: unknown, aggregateId: unknown): AggregateVersionRow | null;
  findLatestAggregateVersion(aggregateId: unknown): AggregateVersionRow | null;
  findPreviousAggregateVersion(
    aggregateId: unknown,
    versionNo: unknown,
  ): AggregateVersionRow | null;
  findSecondLatestAggregateVersion(aggregationId: unknown): AggregateVersionRow | null;
  insertAggregateVersion(row: AggregateVersionInsert): AggregateVersionRow;
  listAggregateVersionRows(
    aggregateId: unknown,
    limit: unknown,
    offset: unknown,
  ): AggregateVersionRow[];
  countAggregateVersions(aggregateId: unknown): number;
  listAggregateVersionRowsForCurrent(
    aggregateId: unknown,
  ): Array<{ id: number; version_no: number; config_json: string }>;
  listAggregateVersionRowsForCleanup(aggregateId: unknown): VersionCleanupRow[];
  deleteAggregateVersionRows(ids: number[]): { changes?: number | bigint };
  updateSnapshotCas(
    id: unknown,
    expectedRevision: unknown,
    value: AggregateSnapshotWriteValue,
    now: string,
  ): { changes?: number | bigint };
  findRowById(id: unknown): AggregateRow | null;
  transaction(fn: () => unknown): unknown;
}

interface VersionStoreDeps {
  repository: VersionRepository;
  content: VersionContent & SnapshotNormalizer;
  clock?: () => number;
  readRetention: () => VersionRetention;
}

export interface VersionStoreContext {
  repository: VersionRepository;
  content: VersionContent & SnapshotNormalizer;
  clock: () => number;
  readRetention: () => VersionRetention;
}

function kindOf(aggregate: SnapshotAggregate): string {
  return String(aggregate.kind || 'substore');
}

function projectRowSnapshot(kind: string, row: AggregateVersionRow): unknown {
  return projectStoredSnapshot(kind, parseJson(row.config_json, {}));
}

function rowIsOmitted(row: AggregateVersionRow) {
  return isOmittedSnapshot(parseJson(row.config_json, null));
}

function rowMeta(kind: string, row: AggregateVersionRow) {
  if (rowIsOmitted(row)) {
    return {
      snapshot: null,
      contentBytes: Number(row.content_bytes) || 0,
      contentHash: String(row.content_hash || ''),
      contentFormat: versionContentFormat(kind),
      text: '',
      omitted: true,
    };
  }
  const snapshot = projectRowSnapshot(kind, row);
  const meta = versionTextMeta(kind, snapshot);
  return {
    snapshot,
    contentBytes: meta.contentBytes,
    contentHash: meta.contentHash,
    contentFormat: meta.contentFormat,
    text: meta.text,
    omitted: false,
  };
}

function versionMeta(kind: string, row: AggregateVersionRow, options: VersionMetaOptions = {}) {
  const effective = rowMeta(kind, row);
  const hasCurrentId = options.currentVersionId !== undefined;
  const isCurrent = hasCurrentId
    ? options.currentVersionId !== null && Number(row.id) === Number(options.currentVersionId)
    : Boolean(options.currentHash && effective.contentHash === options.currentHash);
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
    contentBytes: effective.contentBytes,
    contentHash: effective.contentHash,
    summary: parseJson(row.summary, {}),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    isCurrent,
  };
}

function versionMetaForDiff(kind: string, row: AggregateVersionRow) {
  const effective = rowMeta(kind, row);
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
    contentBytes: effective.contentBytes,
    contentHash: effective.contentHash,
  };
}

function currentSnapshot(ctx: VersionStoreContext, aggregate: InternalAggregate) {
  return buildAggregateSnapshot(ctx.content, aggregate);
}

function currentHashOf(ctx: VersionStoreContext, aggregate: InternalAggregate): string {
  const kind = kindOf(aggregate);
  return versionTextMeta(kind, currentSnapshot(ctx, aggregate)).contentHash;
}

function currentVersionInfo(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
): CurrentVersionInfo {
  const kind = kindOf(aggregate);
  const hash = currentHashOf(ctx, aggregate);
  const stored = ctx.repository.findAggregateVersionByHash(aggregate.id, hash);
  if (stored) {
    return { hash, rowId: Number(stored.id), versionNo: Number(stored.version_no) };
  }
  for (const row of ctx.repository.listAggregateVersionRowsForCurrent(aggregate.id)) {
    const projected = projectStoredSnapshot(kind, parseJson(row.config_json, {}));
    if (versionTextMeta(kind, projected).contentHash === hash) {
      return { hash, rowId: Number(row.id), versionNo: Number(row.version_no) };
    }
  }
  return { hash, rowId: null, versionNo: null };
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
    if (batch.length) {
      removed += Number(ctx.repository.deleteAggregateVersionRows(batch).changes) || 0;
    }
  }
  return removed;
}

function latestHashOf(ctx: VersionStoreContext, kind: string, latest: AggregateVersionRow) {
  // 省略行未保存完整快照，必须使用入库时按完整脱敏内容算出的 content_hash 去重。
  if (rowIsOmitted(latest)) {
    const stored = String(latest.content_hash || '').trim();
    if (stored) return stored;
  }
  return versionTextMeta(kind, projectRowSnapshot(kind, latest)).contentHash;
}

function previousSnapshotOf(
  ctx: VersionStoreContext,
  kind: string,
  options: VersionRecordOptions,
  latest: AggregateVersionRow | null,
) {
  if (options.previousSnapshot !== undefined) return options.previousSnapshot;
  if (options.previousAggregate) {
    return buildAggregateSnapshot(ctx.content, options.previousAggregate);
  }
  return latest ? projectRowSnapshot(kind, latest) : null;
}

interface VersionRecordResult {
  created: boolean;
  omitted?: boolean;
  version?: ReturnType<typeof versionMeta>;
  skipped?: string;
  warning?: string;
}

function logRedactionFallback(aggregateId: number, versionNo: number, fallbackCount: number) {
  if (fallbackCount <= 0) return;
  try {
    logger.warn('聚合版本快照脱敏失败关闭已生效（敏感形态整段替换为占位）', {
      aggregateId,
      versionNo,
      fallbackCount,
    });
  } catch {
    /* 日志失败不影响版本记录 */
  }
}

function record(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  options: VersionRecordOptions = {},
): VersionRecordResult {
  const source = options.source === 'restore' ? 'restore' : 'manual';
  const kind = kindOf(aggregate);
  const report = { fallbackCount: 0 };
  const snapshot = buildAggregateSnapshot(ctx.content, aggregate, report);
  const meta = versionTextMeta(kind, snapshot);
  const latest = ctx.repository.findLatestAggregateVersion(aggregate.id);
  if (source !== 'restore' && latest && latestHashOf(ctx, kind, latest) === meta.contentHash) {
    return { created: false, skipped: 'unchanged' };
  }
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  logRedactionFallback(Number(aggregate.id), versionNo, report.fallbackCount);
  const previous = previousSnapshotOf(ctx, kind, options, latest);
  const omitted = Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > VERSION_SNAPSHOT_MAX_BYTES;
  const summary: VersionSnapshot = summarizeAggregateVersion(kind, previous, snapshot);
  if (omitted) {
    summary.contentOmitted = true;
    try {
      logger.warn('聚合版本快照超过大小上限，未保存完整快照', {
        aggregateId: Number(aggregate.id),
        versionNo,
        bytes: meta.contentBytes,
      });
    } catch {
      /* 日志失败不影响版本记录 */
    }
  }
  const row = ctx.repository.insertAggregateVersion({
    aggregateId: aggregate.id,
    versionNo,
    createdAt: new Date(ctx.clock()).toISOString(),
    actor: options.actor || 'admin',
    source,
    contentBytes: meta.contentBytes,
    contentHash: meta.contentHash,
    summary,
    configJson: omitted ? omittedSnapshotStub() : snapshot,
    restoredFromVersionNo:
      source === 'restore' && options.restoredFromVersionNo
        ? Number(options.restoredFromVersionNo)
        : null,
  });
  return {
    created: true,
    omitted,
    warning: omitted ? '版本快照超过 1 MB 上限，未保存完整快照' : undefined,
    version: versionMeta(kind, row, {
      currentVersionId: Number(row.id),
      currentVersionNo: Number(row.version_no),
    }),
  };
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
  const kind = kindOf(aggregate);
  const total = ctx.repository.countAggregateVersions(aggregate.id);
  const rows = ctx.repository.listAggregateVersionRows(
    aggregate.id,
    pageSize,
    (page - 1) * pageSize,
  );
  const current = currentVersionInfo(ctx, aggregate);
  return {
    rows,
    total,
    currentVersionId: current.rowId,
    currentVersionNo: current.versionNo,
    items: rows.map((row) =>
      versionMeta(kind, row, {
        currentHash: current.hash,
        currentVersionId: current.rowId,
        currentVersionNo: current.versionNo,
      }),
    ),
  };
}

function get(ctx: VersionStoreContext, aggregate: InternalAggregate, versionId: unknown) {
  const kind = kindOf(aggregate);
  const row = ctx.repository.findAggregateVersionRow(versionId, aggregate.id);
  if (!row) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const current = currentVersionInfo(ctx, aggregate);
  const base = versionMeta(kind, row, {
    currentHash: current.hash,
    currentVersionId: current.rowId,
    currentVersionNo: current.versionNo,
  });
  const effective = rowMeta(kind, row);
  if (effective.omitted) {
    return {
      ...base,
      contentFormat: effective.contentFormat,
      content: '',
      truncated: true,
      redaction: true,
      note: OMITTED_VERSION_NOTE,
    };
  }
  const truncated = truncateVersionText(effective.text);
  return {
    ...base,
    contentFormat: effective.contentFormat,
    content: truncated.content,
    truncated: truncated.truncated,
    redaction: true,
    note: AGGREGATE_VERSION_NOTE,
  };
}

function emptyDiff() {
  return {
    identical: true,
    from: null,
    to: null,
    fromText: '',
    toText: '',
    summary: { changed: [] },
    redaction: true,
    note: AGGREGATE_VERSION_NOTE,
    truncated: false,
  };
}

function resolveDiffRows(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  fromId: number | null,
  toId: number | null,
) {
  if (fromId === null && toId === null) {
    const latest = ctx.repository.findLatestAggregateVersion(aggregate.id);
    if (!latest) return null;
  }
  const toRow =
    toId === null
      ? ctx.repository.findLatestAggregateVersion(aggregate.id)
      : ctx.repository.findAggregateVersionRow(toId, aggregate.id);
  if (!toRow) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const fromRow =
    fromId === null
      ? ctx.repository.findSecondLatestAggregateVersion(aggregate.id)
      : ctx.repository.findAggregateVersionRow(fromId, aggregate.id);
  if (fromId !== null && !fromRow) {
    throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  }
  if (fromRow && Number(fromRow.version_no) >= Number(toRow.version_no)) {
    throw new HttpError(422, INVALID_RANGE_MESSAGE, { code: 'invalid_range' });
  }
  return { fromRow, toRow };
}

function diff(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  fromId: number | null,
  toId: number | null,
) {
  const resolved = resolveDiffRows(ctx, aggregate, fromId, toId);
  if (!resolved) return emptyDiff();
  const kind = kindOf(aggregate);
  const fromOmitted = resolved.fromRow ? rowIsOmitted(resolved.fromRow) : false;
  const toOmitted = rowIsOmitted(resolved.toRow);
  if (fromOmitted || toOmitted) {
    const fromMeta = resolved.fromRow ? versionMetaForDiff(kind, resolved.fromRow) : null;
    const toMeta = versionMetaForDiff(kind, resolved.toRow);
    return {
      identical: Boolean(fromMeta && fromMeta.contentHash === toMeta.contentHash),
      from: fromMeta,
      to: toMeta,
      fromText: '',
      toText: '',
      summary: { changed: [], contentOmitted: true },
      redaction: true,
      note: OMITTED_VERSION_NOTE,
      truncated: true,
    };
  }
  const fromSnapshot = resolved.fromRow ? projectRowSnapshot(kind, resolved.fromRow) : null;
  const toSnapshot = projectRowSnapshot(kind, resolved.toRow);
  const fromText = fromSnapshot === null ? '' : versionTextMeta(kind, fromSnapshot).text;
  const toText = versionTextMeta(kind, toSnapshot).text;
  const fromTrunc = truncateVersionText(fromText);
  const toTrunc = truncateVersionText(toText);
  return {
    identical: fromText === toText,
    from: resolved.fromRow ? versionMetaForDiff(kind, resolved.fromRow) : null,
    to: versionMetaForDiff(kind, resolved.toRow),
    fromText: fromTrunc.content,
    toText: toTrunc.content,
    summary: summarizeAggregateVersion(kind, fromSnapshot, toSnapshot),
    redaction: true,
    note: AGGREGATE_VERSION_NOTE,
    truncated: fromTrunc.truncated || toTrunc.truncated,
  };
}

function restore(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  versionId: unknown,
  expectedRevision: unknown,
): RestoreOutcome {
  const kind = kindOf(aggregate);
  const row = ctx.repository.findAggregateVersionRow(versionId, aggregate.id);
  if (!row) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const raw = parseJson(row.config_json, null);
  if (isOmittedSnapshot(raw)) {
    throw new HttpError(422, OMITTED_VERSION_NOTE, { code: 'version_omitted' });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(422, '版本配置损坏，无法恢复', { code: 'payload_invalid' });
  }
  const targetSnapshot = projectStoredSnapshot(kind, raw);
  if (versionTextMeta(kind, targetSnapshot).contentHash === currentHashOf(ctx, aggregate)) {
    throw new HttpError(409, '该版本与当前内容一致，无需恢复', { code: 'no_change' });
  }
  const outcome = restoreTransaction(ctx, aggregate, kind, row, targetSnapshot, expectedRevision);
  if (!outcome.conflict) {
    try {
      cleanup(ctx, aggregate.id);
    } catch {
      /* 清理失败不影响恢复结果 */
    }
  }
  return outcome;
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
    currentHash: (aggregate: InternalAggregate) => currentHashOf(ctx, aggregate),
    currentVersion: (aggregate: InternalAggregate) => currentVersionInfo(ctx, aggregate),
    record: (aggregate: InternalAggregate, options?: VersionRecordOptions) =>
      record(ctx, aggregate, options),
    recordSafe: (aggregate: InternalAggregate, options?: VersionRecordOptions) =>
      recordSafe(ctx, aggregate, options),
    list: (aggregate: InternalAggregate, options: { page: number; pageSize: number }) =>
      list(ctx, aggregate, options),
    get: (aggregate: InternalAggregate, versionId: unknown) => get(ctx, aggregate, versionId),
    diff: (aggregate: InternalAggregate, fromId: number | null, toId: number | null) =>
      diff(ctx, aggregate, fromId, toId),
    restore: (aggregate: InternalAggregate, versionId: unknown, expectedRevision: unknown) =>
      restore(ctx, aggregate, versionId, expectedRevision),
    cleanup: (aggregateId: unknown) => cleanup(ctx, aggregateId),
  };
}
