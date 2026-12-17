/*
 * B5b MCP 聚合版本服务：列表/详情/diff/恢复（If-Match CAS、缺成员拒绝、保留清理）。
 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination, readVersionRetention } from '../../b3b/service.js';
import type { McpAggregationRow, McpRepository } from './repository.js';
import {
  buildMcpAggregationSnapshot,
  cleanupMcpVersions,
  countVersions,
  findVersionMetaByHash,
  findVersionNoById,
  findVersionRow,
  isOmittedVersionRow,
  listVersionRows,
  parseVersionJson,
  recordMcpAggregationVersion,
  resolveVersionDiffRows,
} from './aggregation-version-store.js';
import type { McpAggregationVersionRow, McpVersionStoreDeps } from './aggregation-version-store.js';
import {
  applyRestoreMembers,
  applyRestoreTools,
  changedSnapshotSummary,
  MCP_AGGREGATION_VERSION_NOTE,
  mcpAggregationSnapshotHash,
  missingMembers,
  missingMembersError,
  normalizeMcpVersionSnapshot,
  resolvePlaceholderText,
  snapshotMeta,
  truncateMcpVersionText,
} from './aggregation-version-snapshot.js';
import { isOmittedSnapshot } from '../../../shared/version-redaction.js';
import type { McpVersionSnapshot } from './aggregation-version-snapshot.js';

export { MCP_AGGREGATION_VERSION_NOTE };
export const OMITTED_VERSION_NOTE =
  '版本快照超过 1 MB 上限，未保存完整快照（仅保留内容哈希与大小），无法恢复。';

function snapshotFromRow(row: McpAggregationVersionRow): McpVersionSnapshot {
  return normalizeMcpVersionSnapshot(parseVersionJson(row.config_json, {}));
}

function rowMetaFor(row: McpAggregationVersionRow) {
  if (isOmittedVersionRow(row)) {
    return {
      text: '',
      bytes: Number(row.content_bytes) || 0,
      hash: String(row.content_hash || ''),
    };
  }
  return snapshotMeta(snapshotFromRow(row));
}

function versionMeta(row: McpAggregationVersionRow, current: { id: number | null; hash?: string }) {
  const meta = rowMetaFor(row);
  const isCurrent =
    current.id !== null
      ? Number(row.id) === Number(current.id)
      : Boolean(current.hash === meta.hash);
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
    contentBytes: meta.bytes,
    contentHash: meta.hash,
    summary: parseVersionJson(row.summary, {}),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    isCurrent,
  };
}

function versionMetaForDiff(row: McpAggregationVersionRow) {
  const meta = rowMetaFor(row);
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'manual',
    sourceLabel: row.source === 'restore' ? '恢复' : '保存',
    contentBytes: meta.bytes,
    contentHash: meta.hash,
  };
}

function currentVersionInfo(
  deps: McpVersionStoreDeps,
  aggregationId: unknown,
): { hash: string; id: number | null; versionNo: number | null } {
  const snapshot = buildMcpAggregationSnapshot(deps.repo, aggregationId);
  const hash = snapshot ? snapshotMeta(snapshot).hash : '';
  const found = hash ? findVersionMetaByHash(deps.repo.db, aggregationId, hash) : null;
  return {
    hash,
    id: found ? Number(found.id) : null,
    versionNo: found ? Number(found.version_no) : null,
  };
}

function requireAggregation(repo: McpRepository, id: unknown): McpAggregationRow {
  const row = repo.getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  return row;
}

function parseVersionId(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value;
  if (typeof value === 'string' && /^[1-9][0-9]{0,11}$/.test(value)) return Number(value);
  throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
}

function parseOptionalVersionId(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  return parseVersionId(value);
}

function listVersions(
  deps: McpVersionStoreDeps,
  aggregationId: unknown,
  query: { page?: unknown; pageSize?: unknown },
) {
  requireAggregation(deps.repo, aggregationId);
  const rawSize = query?.pageSize;
  const defaultSize = rawSize === undefined || rawSize === null || rawSize === '' ? 20 : rawSize;
  const { page, pageSize, offset } = readPagination({ page: query?.page, pageSize: defaultSize });
  const total = countVersions(deps.repo.db, aggregationId);
  const rows = listVersionRows(deps.repo.db, aggregationId, pageSize, offset);
  const current = currentVersionInfo(deps, aggregationId);
  return {
    items: rows.map((row) => versionMeta(row, current)),
    pagination: paginationOf({ page, pageSize, total }),
    meta: {
      currentVersionId: current.id,
      currentVersionNo: current.id
        ? (findVersionNoById(deps.repo.db, aggregationId, current.id) ?? null)
        : null,
      retention: readVersionRetention(deps.repo.db),
      note: MCP_AGGREGATION_VERSION_NOTE,
    },
  };
}

function getVersion(deps: McpVersionStoreDeps, aggregationId: unknown, versionId: unknown) {
  requireAggregation(deps.repo, aggregationId);
  const row = findVersionRow(deps.repo.db, aggregationId, parseVersionId(versionId));
  if (!row) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const current = currentVersionInfo(deps, aggregationId);
  const base = versionMeta(row, current);
  if (isOmittedVersionRow(row)) {
    return {
      ...base,
      contentFormat: 'json',
      content: '',
      truncated: true,
      redaction: true,
      note: OMITTED_VERSION_NOTE,
    };
  }
  const truncated = truncateMcpVersionText(snapshotMeta(snapshotFromRow(row)).text);
  return {
    ...base,
    contentFormat: 'json',
    content: truncated.content,
    truncated: truncated.truncated,
    redaction: true,
    note: MCP_AGGREGATION_VERSION_NOTE,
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
    note: MCP_AGGREGATION_VERSION_NOTE,
    truncated: false,
  };
}

function diffVersions(
  deps: McpVersionStoreDeps,
  aggregationId: unknown,
  from: unknown,
  to: unknown,
) {
  requireAggregation(deps.repo, aggregationId);
  const resolved = resolveVersionDiffRows(
    deps,
    aggregationId,
    parseOptionalVersionId(from),
    parseOptionalVersionId(to),
  );
  if (!resolved) return emptyDiff();
  const fromMeta = resolved.fromRow ? versionMetaForDiff(resolved.fromRow) : null;
  const toMeta = versionMetaForDiff(resolved.toRow);
  const omitted =
    (resolved.fromRow ? isOmittedVersionRow(resolved.fromRow) : false) ||
    isOmittedVersionRow(resolved.toRow);
  if (omitted) {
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
  const fromSnap = resolved.fromRow ? snapshotFromRow(resolved.fromRow) : null;
  const toSnap = snapshotFromRow(resolved.toRow);
  const fromText = fromSnap ? snapshotMeta(fromSnap).text : '';
  const toText = snapshotMeta(toSnap).text;
  const fromTrunc = truncateMcpVersionText(fromText);
  const toTrunc = truncateMcpVersionText(toText);
  return {
    identical: fromText === toText,
    from: resolved.fromRow ? versionMetaForDiff(resolved.fromRow) : null,
    to: versionMetaForDiff(resolved.toRow),
    fromText: fromTrunc.content,
    toText: toTrunc.content,
    summary: changedSnapshotSummary(fromSnap, toSnap),
    redaction: true,
    note: MCP_AGGREGATION_VERSION_NOTE,
    truncated: fromTrunc.truncated || toTrunc.truncated,
  };
}

function applyRestore(
  deps: McpVersionStoreDeps,
  aggregation: McpAggregationRow,
  target: McpVersionSnapshot,
  currentSnapshot: McpVersionSnapshot,
  targetVersionNo: number,
  expectedRevision: unknown,
) {
  return deps.repo.transaction(() => {
    const now = new Date(Number(deps.clock())).toISOString();
    const description = resolvePlaceholderText(
      target.description,
      String(aggregation.description || ''),
    );
    const updated = deps.repo.db
      .prepare(
        `UPDATE mcp_aggregations
            SET description = ?, revision = revision + 1, updated_at = ?
          WHERE id = ? AND revision = ?`,
      )
      .run(description, now, Number(aggregation.id), Number(expectedRevision));
    if (Number(updated.changes || 0) !== 1) {
      return {
        conflict: true,
        currentRevision: Number(deps.repo.getAggregationRow(aggregation.id)?.revision || 0),
      };
    }
    applyRestoreMembers(deps.repo, aggregation.id, target.members);
    applyRestoreTools(
      deps.repo,
      aggregation.id,
      target.members.map((member) => member.id),
      target.tools,
    );
    const recorded = recordMcpAggregationVersion(deps, aggregation.id, {
      source: 'restore',
      previousSnapshot: currentSnapshot,
      restoredFromVersionNo: targetVersionNo,
      cleanup: false,
    });
    return {
      aggregationRow: deps.repo.getAggregationRow(aggregation.id),
      version: recorded.row ? versionMeta(recorded.row, { id: Number(recorded.row.id) }) : null,
      restoredFromVersionNo: targetVersionNo,
    };
  });
}

function restoreVersion(
  deps: McpVersionStoreDeps,
  aggregationId: unknown,
  versionId: unknown,
  expectedRevision: unknown,
) {
  const aggregation = requireAggregation(deps.repo, aggregationId);
  const row = findVersionRow(deps.repo.db, aggregationId, parseVersionId(versionId));
  if (!row) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const raw = parseVersionJson(row.config_json, null);
  if (isOmittedSnapshot(raw)) {
    throw new HttpError(422, OMITTED_VERSION_NOTE, { code: 'version_omitted' });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(422, '版本配置损坏，无法恢复', { code: 'payload_invalid' });
  }
  const target = normalizeMcpVersionSnapshot(raw);
  const currentSnapshot = buildMcpAggregationSnapshot(deps.repo, aggregationId);
  if (!currentSnapshot) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  if (mcpAggregationSnapshotHash(target) === mcpAggregationSnapshotHash(currentSnapshot)) {
    throw new HttpError(409, '该版本与当前内容一致，无需恢复', { code: 'no_change' });
  }
  const currentIds = new Set(deps.repo.listMemberRows(aggregationId).map((m) => Number(m.id)));
  const missing = missingMembers(target.members, currentIds);
  if (missing.length) throw missingMembersError(missing);
  const outcome = applyRestore(
    deps,
    aggregation,
    target,
    currentSnapshot,
    Number(row.version_no),
    expectedRevision,
  );
  if (!outcome.conflict) {
    try {
      cleanupMcpVersions(deps.repo.db, deps.clock, aggregationId);
    } catch {
      /* 清理失败不影响恢复结果 */
    }
  }
  return outcome;
}

export function createMcpAggregationVersionService(deps: McpVersionStoreDeps) {
  return {
    list: (aggregationId: unknown, query: { page?: unknown; pageSize?: unknown }) =>
      listVersions(deps, aggregationId, query),
    get: (aggregationId: unknown, versionId: unknown) => getVersion(deps, aggregationId, versionId),
    diff: (aggregationId: unknown, from: unknown, to: unknown) =>
      diffVersions(deps, aggregationId, from, to),
    restore: (aggregationId: unknown, versionId: unknown, expectedRevision: unknown) =>
      restoreVersion(deps, aggregationId, versionId, expectedRevision),
  };
}

export type McpAggregationVersionService = ReturnType<typeof createMcpAggregationVersionService>;
