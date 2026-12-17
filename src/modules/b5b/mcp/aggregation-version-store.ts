/*
 * B5b MCP 聚合版本存储行访问：快照构建、幂等写入、保留清理与表级删除。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import { readVersionRetention } from '../../b3b/service.js';
import {
  isOmittedSnapshot,
  omittedSnapshotStub,
  VERSION_SNAPSHOT_MAX_BYTES,
} from '../../../shared/version-redaction.js';
import type { RedactionReport } from '../../../shared/version-redaction.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { McpRepository } from './repository.js';
import {
  changedSnapshotSummary,
  normalizeMcpVersionSnapshot,
  snapshotMeta,
} from './aggregation-version-snapshot.js';
import type {
  McpVersionMember,
  McpVersionSnapshot,
  McpVersionTool,
} from './aggregation-version-snapshot.js';

const CLEANUP_BATCH_SIZE = 500;
const logger = moduleLogger('mcp-aggregation-versions');

export interface McpAggregationVersionRow {
  id: number;
  aggregation_id: number;
  version_no: number;
  created_at: string;
  actor: string;
  source: string;
  content_bytes: number;
  content_hash: string;
  summary: string;
  config_json: string;
  restored_from_version_no: number | null;
}

export interface McpVersionStoreDeps {
  repo: McpRepository;
  clock: () => number;
}

export interface McpVersionRecordOptions {
  source?: string;
  actor?: string;
  previousSnapshot?: unknown;
  restoredFromVersionNo?: number | null;
  cleanup?: boolean;
}

export function parseVersionJson(value: string | null | undefined, fallback: unknown) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function isOmittedVersionRow(row: Pick<McpAggregationVersionRow, 'config_json'>): boolean {
  return isOmittedSnapshot(parseVersionJson(row.config_json, null));
}

export function buildMcpAggregationSnapshot(
  repo: McpRepository,
  aggregationId: unknown,
  report?: RedactionReport,
): McpVersionSnapshot | null {
  const row = repo.getAggregationRow(aggregationId);
  if (!row) return null;
  const members: McpVersionMember[] = repo.listMemberRows(aggregationId).map((member) => ({
    id: Number(member.id),
    name: String(member.name ?? ''),
    slug: String(member.slug ?? ''),
    transport: String(member.transport ?? ''),
    host: String(member.host ?? ''),
    enabled: Boolean(member.enabled),
  }));
  const tools: McpVersionTool[] = repo.listAggregationToolPrefs(aggregationId).map((pref) => ({
    serverId: Number(pref.server_id),
    toolName: String(pref.tool_name ?? ''),
    enabled: Boolean(pref.enabled),
  }));
  return normalizeMcpVersionSnapshot(
    {
      description: row.description || '',
      members,
      tools,
    },
    report,
  );
}

export function findVersionRow(
  db: PlatformDatabase,
  aggregationId: unknown,
  versionId: unknown,
): McpAggregationVersionRow | null {
  return (
    (db
      .prepare('SELECT * FROM mcp_aggregation_versions WHERE aggregation_id = ? AND id = ?')
      .get(Number(aggregationId), Number(versionId)) as unknown as McpAggregationVersionRow) || null
  );
}

export function findLatestVersionRow(
  db: PlatformDatabase,
  aggregationId: unknown,
): McpAggregationVersionRow | null {
  return (
    (db
      .prepare(
        'SELECT * FROM mcp_aggregation_versions WHERE aggregation_id = ? ORDER BY version_no DESC LIMIT 1',
      )
      .get(Number(aggregationId)) as unknown as McpAggregationVersionRow) || null
  );
}

export function findPreviousVersionRow(
  db: PlatformDatabase,
  aggregationId: unknown,
  versionNo: unknown,
): McpAggregationVersionRow | null {
  return (
    (db
      .prepare(
        `SELECT * FROM mcp_aggregation_versions
          WHERE aggregation_id = ? AND version_no < ? ORDER BY version_no DESC LIMIT 1`,
      )
      .get(Number(aggregationId), Number(versionNo)) as unknown as McpAggregationVersionRow) || null
  );
}

export function findSecondLatestVersionRow(
  db: PlatformDatabase,
  aggregationId: unknown,
): McpAggregationVersionRow | null {
  return (
    (db
      .prepare(
        `SELECT * FROM mcp_aggregation_versions
          WHERE aggregation_id = ? ORDER BY version_no DESC LIMIT 1 OFFSET 1`,
      )
      .get(Number(aggregationId)) as unknown as McpAggregationVersionRow) || null
  );
}

export function findVersionMetaByHash(
  db: PlatformDatabase,
  aggregationId: unknown,
  hash: string,
): { id: number; version_no: number } | null {
  return (
    (db
      .prepare(
        `SELECT id, version_no FROM mcp_aggregation_versions
          WHERE aggregation_id = ? AND content_hash = ? ORDER BY version_no DESC LIMIT 1`,
      )
      .get(Number(aggregationId), hash) as { id: number; version_no: number } | undefined) || null
  );
}

export function findVersionNoById(
  db: PlatformDatabase,
  aggregationId: unknown,
  versionId: number,
): number | null {
  const row = db
    .prepare('SELECT version_no FROM mcp_aggregation_versions WHERE aggregation_id = ? AND id = ?')
    .get(Number(aggregationId), versionId) as { version_no?: number } | undefined;
  return row ? Number(row.version_no) : null;
}

export function listVersionRows(
  db: PlatformDatabase,
  aggregationId: unknown,
  limit: number,
  offset: number,
): McpAggregationVersionRow[] {
  return db
    .prepare(
      `SELECT * FROM mcp_aggregation_versions
        WHERE aggregation_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?`,
    )
    .all(Number(aggregationId), limit, offset) as unknown as McpAggregationVersionRow[];
}

export function countVersions(db: PlatformDatabase, aggregationId: unknown): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM mcp_aggregation_versions WHERE aggregation_id = ?')
    .get(Number(aggregationId)) as { n?: number } | undefined;
  return Number(row?.n) || 0;
}

function insertVersionRow(
  db: PlatformDatabase,
  row: {
    aggregationId: unknown;
    versionNo: number;
    createdAt: string;
    actor: string;
    source: string;
    contentBytes: number;
    contentHash: string;
    summary: unknown;
    configJson: unknown;
    restoredFromVersionNo: number | null;
  },
): McpAggregationVersionRow {
  const result = db
    .prepare(
      `INSERT INTO mcp_aggregation_versions
        (aggregation_id, version_no, created_at, actor, source, content_bytes,
         content_hash, summary, config_json, restored_from_version_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(row.aggregationId),
      row.versionNo,
      row.createdAt,
      row.actor,
      row.source,
      row.contentBytes,
      row.contentHash,
      JSON.stringify(row.summary || {}),
      JSON.stringify(row.configJson || {}),
      row.restoredFromVersionNo,
    );
  return db
    .prepare('SELECT * FROM mcp_aggregation_versions WHERE id = ?')
    .get(result.lastInsertRowid) as unknown as McpAggregationVersionRow;
}

export function deleteMcpAggregationVersions(repo: McpRepository, aggregationId: unknown): void {
  repo.db
    .prepare('DELETE FROM mcp_aggregation_versions WHERE aggregation_id = ?')
    .run(Number(aggregationId));
}

export function cleanupMcpVersions(
  db: PlatformDatabase,
  clock: () => number,
  aggregationId: unknown,
): number {
  const retention = readVersionRetention(db);
  const count = Math.max(1, Number(retention.count) || 50);
  const days = Math.max(1, Number(retention.days) || 180);
  const cutoff = new Date(Number(clock()) - days * 86400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, version_no, created_at FROM mcp_aggregation_versions
        WHERE aggregation_id = ? ORDER BY version_no DESC`,
    )
    .all(Number(aggregationId)) as Array<{ id: number; version_no: number; created_at: string }>;
  const ids: number[] = [];
  rows.forEach((row, index) => {
    if (index === 0) return;
    if (index >= count || row.created_at < cutoff) ids.push(Number(row.id));
  });
  let removed = 0;
  for (let offset = 0; offset < ids.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + CLEANUP_BATCH_SIZE);
    if (!batch.length) continue;
    const marks = batch.map(() => '?').join(',');
    const result = db
      .prepare(`DELETE FROM mcp_aggregation_versions WHERE id IN (${marks})`)
      .run(...batch);
    removed += Number(result.changes) || 0;
  }
  return removed;
}

function logRedactionFallback(aggregationId: number, versionNo: number, fallbackCount: number) {
  if (fallbackCount <= 0) return;
  try {
    logger.warn('MCP 聚合版本快照脱敏失败关闭已生效（敏感形态整段替换为占位）', {
      aggregationId,
      versionNo,
      fallbackCount,
    });
  } catch {
    /* 日志失败不影响版本记录 */
  }
}

function logOmittedMcpSnapshot(aggregationId: number, versionNo: number, bytes: number): void {
  try {
    logger.warn('MCP 聚合版本快照超过大小上限，未保存完整快照', {
      aggregationId,
      versionNo,
      bytes,
    });
  } catch {
    /* 日志失败不影响版本记录 */
  }
}

export function recordMcpAggregationVersion(
  deps: McpVersionStoreDeps,
  aggregationId: unknown,
  options: McpVersionRecordOptions = {},
) {
  const report = { fallbackCount: 0 };
  const snapshot = buildMcpAggregationSnapshot(deps.repo, aggregationId, report);
  if (!snapshot) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const meta = snapshotMeta(snapshot);
  const latest = findLatestVersionRow(deps.repo.db, aggregationId);
  const source = options.source === 'restore' ? 'restore' : 'manual';
  if (source !== 'restore' && latest && latest.content_hash === meta.hash) {
    return { created: false, row: null };
  }
  const previous =
    options.previousSnapshot !== undefined
      ? options.previousSnapshot
      : latest
        ? parseVersionJson(latest.config_json, {})
        : null;
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  logRedactionFallback(Number(aggregationId), versionNo, report.fallbackCount);
  const omitted = Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > VERSION_SNAPSHOT_MAX_BYTES;
  const summary: Record<string, unknown> = changedSnapshotSummary(previous, snapshot);
  if (omitted) {
    summary.contentOmitted = true;
    logOmittedMcpSnapshot(Number(aggregationId), versionNo, meta.bytes);
  }
  const row = insertVersionRow(deps.repo.db, {
    aggregationId,
    versionNo,
    createdAt: new Date(Number(deps.clock())).toISOString(),
    actor: options.actor || 'admin',
    source,
    contentBytes: meta.bytes,
    contentHash: meta.hash,
    summary,
    configJson: omitted ? omittedSnapshotStub() : snapshot,
    restoredFromVersionNo:
      source === 'restore' && options.restoredFromVersionNo
        ? Number(options.restoredFromVersionNo)
        : null,
  });
  if (options.cleanup !== false) {
    try {
      cleanupMcpVersions(deps.repo.db, deps.clock, aggregationId);
    } catch {
      /* 清理失败不影响写入 */
    }
  }
  return { created: true, row };
}

export function resolveVersionDiffRows(
  deps: McpVersionStoreDeps,
  aggregationId: unknown,
  fromId: number | null,
  toId: number | null,
) {
  if (fromId === null && toId === null) {
    if (!findLatestVersionRow(deps.repo.db, aggregationId)) return null;
  }
  const toRow =
    toId === null
      ? findLatestVersionRow(deps.repo.db, aggregationId)
      : findVersionRow(deps.repo.db, aggregationId, toId);
  if (!toRow) throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  const fromRow =
    fromId === null
      ? findSecondLatestVersionRow(deps.repo.db, aggregationId)
      : findVersionRow(deps.repo.db, aggregationId, fromId);
  if (fromId !== null && !fromRow) {
    throw new HttpError(404, '版本不存在或已清理', { code: 'not_found' });
  }
  if (fromRow && Number(fromRow.version_no) >= Number(toRow.version_no)) {
    throw new HttpError(422, '请选择两个不同版本，且旧版本在前', { code: 'invalid_range' });
  }
  return { fromRow, toRow };
}
