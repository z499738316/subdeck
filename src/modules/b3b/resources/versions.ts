/* B3b 资源版本存储与 diff/restore（注入 db/crypto；顶层函数 + 轻量工厂）。 */
import { parsePositiveInt } from '../../../shared/number.js';
import {
  aiFlagsForPayload,
  buildVersionPayload,
  clonePlainObject,
  normalizePayloadKind,
  versionContentBytes,
  versionPayloadHash,
} from './versions-service.js';
import { computeVersionSummary } from './versions-service.js';
import { collectSensitiveKeys } from './versions-service.js';
import {
  VERSIONED_KINDS,
  VERSION_NOTE,
  VERSION_PAYLOAD_VERSION,
  VERSION_SOURCES,
  logVersionError,
  versionError,
} from './versions-service.js';
import { createRestoreResourceVersion } from './versions-service.js';
import { readVersionRetention } from '../service.js';
import { buildFieldDiff, diffLinesForPayload, versionMetaForDiff } from './version-diff.js';
import { findResourceRow } from './repository.js';
import { resourceView } from './view.js';
import { enabledKeyCount } from './ai.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import type { ResourceRow } from './repository.js';
import type { KeyChangeCrypto } from './key-change.js';
import type { ResourceView } from './view.js';
import { sanitizeLegacyVersionPayload as sanitizeLegacyPayload } from './versions/payload.js';
import type { PayloadAi, VersionPayload } from './versions/payload.js';

/** resource_versions 行（payload_encrypted 只进 DB，不下发）。 */
export interface VersionRow extends SqlRow {
  id: number;
  resource_id: number;
  version_no: number;
  created_at: string;
  actor: string | null;
  source: string;
  content_bytes: number;
  content_hash: string;
  summary: string | null;
  restored_from_version_no: number | null;
  payload_version: number;
  ai_flags: string | null;
  payload_encrypted: string | null;
}

export interface VersionStoreOptions {
  db: PlatformDatabase;
  crypto: KeyChangeCrypto;
  clock?: () => number;
}

export interface VersionContext {
  db: PlatformDatabase;
  crypto: KeyChangeCrypto;
  clock: () => number;
}

export interface VersionSource {
  id: number;
  kind?: unknown;
  ai?: PayloadAi | null;
  [key: string]: unknown;
}

export interface RecordOptions {
  source?: string;
  actor?: string;
  previousResource?: VersionSource | null;
  restoredFromVersionNo?: number | null;
  now?: string;
}

export interface VersionListOptions {
  page?: number;
  pageSize?: number;
}

export interface BuildVersionRowInput {
  resourceId: unknown;
  versionNo: number;
  createdAt: string;
  actor?: string;
  source: string;
  payload: VersionPayload;
  summary?: unknown;
  restoredFromVersionNo: number | null;
}

export interface VersionMeta {
  id: number;
  resourceId: number;
  versionNo: number;
  createdAt?: string;
  actor: string;
  source?: string;
  contentBytes: number;
  contentHash?: string;
  summary: unknown;
  restoredFromVersionNo: number | null;
  payloadVersion: number;
  isCurrent: boolean;
  aiFlags: { allowPrivate: boolean; requiresAuth: boolean } | null;
}

export interface VersionRecordResult {
  created: boolean;
  skipped: string;
  warning?: string;
  version?: VersionMeta;
}

import type { ResourceRestoreConsistency } from './versions/restore-consistency.js';

export interface VersionRestoreOptions {
  revision?: unknown;
  actor?: string;
  onConsistency?: (evidence: ResourceRestoreConsistency) => void;
}

export interface VersionStore {
  record(resource: VersionSource, options?: RecordOptions): VersionRecordResult;
  recordSafe(resource: VersionSource, options?: RecordOptions): VersionRecordResult;
  list(id: unknown, options?: VersionListOptions): unknown;
  diff(id: unknown, from: unknown, to: unknown): unknown;
  cleanup(id: unknown): number;
  restore(id: unknown, versionId: unknown, options: VersionRestoreOptions): unknown;
}

const SELECT_VERSION = 'SELECT * FROM resource_versions WHERE';

function parseJson(
  value: string | null | undefined,
  fallback: Record<string, unknown>,
): Record<string, unknown>;
function parseJson(value: string | null | undefined, fallback: null): VersionPayload | null;
function parseJson(value: string | null | undefined, fallback: unknown): unknown;
function parseJson(value: string | null | undefined, fallback: unknown): unknown {
  try {
    const parsed = JSON.parse(value || '');
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function rowToVersionMeta(
  row: VersionRow,
  { isCurrent = false }: { isCurrent?: boolean } = {},
): VersionMeta {
  const flags = row.ai_flags ? parseJson(row.ai_flags, {}) : null;
  return {
    id: Number(row.id),
    resourceId: Number(row.resource_id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source,
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash,
    summary: parseJson(row.summary, {}),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    payloadVersion: Number(row.payload_version) || 1,
    isCurrent: Boolean(isCurrent),
    aiFlags: flags
      ? { allowPrivate: Boolean(flags.allowPrivate), requiresAuth: Boolean(flags.requiresAuth) }
      : null,
  };
}

function decryptVersionPayload(ctx: VersionContext, row: VersionRow | null | undefined) {
  if (!row || Number(row.payload_version) !== VERSION_PAYLOAD_VERSION) return null;
  const plain = ctx.crypto.decryptSecret(row.payload_encrypted);
  if (plain === null) return null;
  const payload = parseJson(plain, null);
  if (!payload || payload.v !== VERSION_PAYLOAD_VERSION) return null;
  if (versionPayloadHash(payload) !== row.content_hash) return null;
  return sanitizeLegacyPayload(payload);
}

function latestRow(ctx: VersionContext, resourceId: unknown): VersionRow | null {
  return (
    (ctx.db
      .prepare(`${SELECT_VERSION} resource_id = ? ORDER BY version_no DESC LIMIT 1`)
      .get(Number(resourceId)) as VersionRow | undefined) || null
  );
}

function buildRow(ctx: VersionContext, row: BuildVersionRowInput) {
  const payload = row.payload;
  return {
    resource_id: Number(row.resourceId),
    version_no: row.versionNo,
    created_at: row.createdAt,
    actor: String(row.actor || ''),
    source:
      typeof row.source === 'string' && VERSION_SOURCES.includes(row.source)
        ? row.source
        : 'manual',
    content_bytes: versionContentBytes(payload),
    content_hash: versionPayloadHash(payload),
    summary: JSON.stringify(row.summary || {}),
    restored_from_version_no: row.restoredFromVersionNo,
    payload_version: VERSION_PAYLOAD_VERSION,
    ai_flags: payload.kind === 'ai_model' ? JSON.stringify(aiFlagsForPayload(payload)) : null,
    payload_encrypted: ctx.crypto.encryptSecret(JSON.stringify(payload)),
  };
}

function insertRow(ctx: VersionContext, row: ReturnType<typeof buildRow>): number {
  const result = ctx.db
    .prepare(
      `INSERT INTO resource_versions
        (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.resource_id,
      row.version_no,
      row.created_at,
      row.actor,
      row.source,
      row.content_bytes,
      row.content_hash,
      row.summary,
      row.restored_from_version_no,
      row.payload_version,
      row.ai_flags,
      row.payload_encrypted,
    );
  return Number(result.lastInsertRowid);
}

function record(
  ctx: VersionContext,
  resource: VersionSource,
  options: RecordOptions = {},
): VersionRecordResult {
  const {
    source = 'manual',
    actor = 'admin',
    previousResource = null,
    restoredFromVersionNo = null,
    now = new Date(ctx.clock()).toISOString(),
  } = options;
  if (!VERSIONED_KINDS.has(normalizePayloadKind(resource))) {
    return { created: false, skipped: 'unsupported' };
  }
  const payload = buildVersionPayload(resource);
  const contentHash = versionPayloadHash(payload);
  const previousPayload = previousResource ? buildVersionPayload(previousResource) : null;
  if (previousPayload && versionPayloadHash(previousPayload) === contentHash) {
    return { created: false, skipped: 'unchanged' };
  }
  const latest = latestRow(ctx, resource.id);
  if (!previousPayload && latest && latest.content_hash === contentHash) {
    return { created: false, skipped: 'unchanged' };
  }
  const summary = computeVersionSummary(
    previousPayload || decryptVersionPayload(ctx, latest),
    payload,
  );
  const row = buildRow(ctx, {
    resourceId: resource.id,
    versionNo: latest ? Number(latest.version_no) + 1 : 1,
    createdAt: now,
    actor,
    source,
    payload,
    summary,
    restoredFromVersionNo: source === 'restore' ? restoredFromVersionNo : null,
  });
  const id = insertRow(ctx, row);
  return { created: true, skipped: '', version: rowToVersionMeta({ ...row, id }) };
}

function cleanup(ctx: VersionContext, resourceId: unknown): number {
  const id = parsePositiveInt(resourceId);
  if (id === null) return 0;
  const retention = readVersionRetention(ctx.db);
  const cutoff = new Date(ctx.clock() - retention.days * 86400_000).toISOString();
  const rows = ctx.db
    .prepare(`${SELECT_VERSION} resource_id = ? ORDER BY version_no DESC`)
    .all(id) as VersionRow[];
  const remove = rows
    .filter((row, index) => index > 0 && (index >= retention.count || row.created_at < cutoff))
    .map((row) => Number(row.id));
  let removed = 0;
  for (let offset = 0; offset < remove.length; offset += 500) {
    const batch = remove.slice(offset, offset + 500);
    const marks = batch.map(() => '?').join(',');
    removed += Number(
      ctx.db.prepare(`DELETE FROM resource_versions WHERE id IN (${marks})`).run(...batch).changes,
    );
  }
  return removed;
}

function recordSafe(
  ctx: VersionContext,
  resource: VersionSource,
  options: RecordOptions = {},
): VersionRecordResult {
  try {
    const result = record(ctx, resource, options);
    if (result.created) {
      try {
        cleanup(ctx, resource.id);
      } catch (err) {
        logVersionError('清理失败', resource.id, err as { message?: string; name?: string });
      }
    }
    return result;
  } catch (err) {
    logVersionError('写入失败', resource.id, err as { message?: string; name?: string });
    return { created: false, skipped: 'failed', warning: '本次保存未生成版本' };
  }
}

function requireResourceRow(ctx: VersionContext, resourceId: unknown): ResourceRow {
  const id = parsePositiveInt(resourceId);
  if (id === null) throw versionError(400, 'invalid_parameter', '请求参数无效');
  const row = findResourceRow(ctx.db, id);
  if (!row) throw versionError(404, 'resource_not_found', '资源不存在或已删除');
  return row;
}

function toResource(ctx: VersionContext, row: ResourceRow): ResourceView {
  return resourceView(row, { includeContent: true, hasKey: enabledKeyCount(ctx.db, row.id) > 0 });
}

function currentVersionRow(ctx: VersionContext, resource: VersionSource): VersionRow | null {
  if (!VERSIONED_KINDS.has(normalizePayloadKind(resource))) return null;
  const hash = versionPayloadHash(buildVersionPayload(resource));
  return (
    (ctx.db
      .prepare(
        `${SELECT_VERSION} resource_id = ? AND content_hash = ? AND payload_version = ?
         ORDER BY version_no DESC LIMIT 1`,
      )
      .get(resource.id, hash, VERSION_PAYLOAD_VERSION) as VersionRow | undefined) || null
  );
}

function list(
  ctx: VersionContext,
  resourceId: unknown,
  { page = 1, pageSize = 50 }: VersionListOptions = {},
) {
  const resource = toResource(ctx, requireResourceRow(ctx, resourceId));
  const total = Number(
    ctx.db
      .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
      .get(resource.id)?.n,
  );
  const rows = ctx.db
    .prepare(`${SELECT_VERSION} resource_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?`)
    .all(resource.id, pageSize, (page - 1) * pageSize) as VersionRow[];
  const current = currentVersionRow(ctx, resource);
  const currentVersionNo = current ? Number(current.version_no) : null;
  return {
    items: rows.map((row) =>
      rowToVersionMeta(row, {
        isCurrent: currentVersionNo !== null && Number(row.version_no) === currentVersionNo,
      }),
    ),
    page,
    pageSize,
    total,
    hasMore: page * pageSize < total,
    currentVersionId: current ? Number(current.id) : null,
    currentVersionNo,
    retention: readVersionRetention(ctx.db),
    note: VERSION_NOTE,
  };
}

function diff(ctx: VersionContext, resourceId: unknown, fromId: unknown, toId: unknown) {
  const row = requireResourceRow(ctx, resourceId);
  const fromValue = parsePositiveInt(fromId);
  const toValue = parsePositiveInt(toId);
  if (fromValue === null || toValue === null) {
    throw versionError(422, 'invalid_range', '请选择两个不同版本，且旧版本在前');
  }
  const select = ctx.db.prepare(`${SELECT_VERSION} id = ? AND resource_id = ?`);
  const fromRow = select.get(fromValue, row.id) as VersionRow | undefined;
  const toRow = select.get(toValue, row.id) as VersionRow | undefined;
  if (!fromRow || !toRow) throw versionError(404, 'not_found', '该版本不存在或已被保留策略清理');
  if (Number(fromRow.version_no) >= Number(toRow.version_no)) {
    throw versionError(422, 'invalid_range', '请选择两个不同版本，且旧版本在前');
  }
  const fromPayload = decryptVersionPayload(ctx, fromRow);
  const toPayload = decryptVersionPayload(ctx, toRow);
  if (!fromPayload || !toPayload || fromPayload.kind !== toPayload.kind) {
    throw versionError(422, 'payload_invalid', '版本内容校验失败，当前内容未改变');
  }
  const identical = versionPayloadHash(fromPayload) === versionPayloadHash(toPayload);
  const fields = identical ? [] : buildFieldDiff(fromPayload, toPayload);
  const lines = identical
    ? { lines: [], addedLines: 0, removedLines: 0, truncated: false, sensitive: false }
    : diffLinesForPayload(fromPayload, toPayload);
  const sensitiveKeys = identical ? [] : collectSensitiveKeys(fromPayload, toPayload);
  return {
    from: versionMetaForDiff(fromRow),
    to: versionMetaForDiff(toRow),
    identical,
    truncated: lines.truncated,
    fields,
    lines: lines.lines,
    counts: {
      addedLines: lines.addedLines,
      removedLines: lines.removedLines,
      changedFields: fields.length,
    },
    redaction: {
      applied:
        !identical &&
        (sensitiveKeys.length > 0 || lines.sensitive || fields.some((f) => f.redacted)),
      sensitiveKeys,
    },
  };
}

function restoreDeps(ctx: VersionContext) {
  return {
    db: ctx.db,
    findResourceRowById: (id: unknown) => findResourceRow(ctx.db, id),
    rowToResource: (rawRow: ResourceRow) => toResource(ctx, rawRow),
    requireResource: (id: unknown) => toResource(ctx, requireResourceRow(ctx, id)),
    parsePositiveInt,
    versionError,
    decryptVersionPayload: (row: VersionRow | null | undefined) => decryptVersionPayload(ctx, row),
    normalizePayloadKind,
    VERSIONED_KINDS,
    buildVersionPayload,
    versionPayloadHash,
    aiFlagsForPayload,
    clonePlainObject,
    latestVersionRow: (id: unknown) => latestRow(ctx, id),
    computeVersionSummary,
    buildVersionRow: (row: BuildVersionRowInput) => buildRow(ctx, row),
    insertVersionRow: (row: ReturnType<typeof buildRow>) => insertRow(ctx, row),
    rowToVersionMeta,
    logVersionError,
    cleanupResourceVersions: (id: unknown) => cleanup(ctx, id),
  };
}

export function createVersionStore({
  db,
  crypto,
  clock = Date.now,
}: VersionStoreOptions): VersionStore {
  const ctx: VersionContext = { db, crypto, clock };
  const restore = createRestoreResourceVersion(restoreDeps(ctx)) as (
    id: unknown,
    versionId: unknown,
    options?: VersionRestoreOptions,
  ) => unknown;
  return {
    record: (resource, options) => record(ctx, resource, options),
    recordSafe: (resource, options) => recordSafe(ctx, resource, options),
    list: (id, options) => list(ctx, id, options),
    diff: (id, from, to) => diff(ctx, id, from, to),
    cleanup: (id) => cleanup(ctx, id),
    restore: (id: unknown, versionId: unknown, options: VersionRestoreOptions) =>
      restore(id, versionId, options),
  };
}

/* ------------------------------------------------------------------ */
/* 旧版本快照一次性清理（幂等；失败整步回滚）                          */
/* ------------------------------------------------------------------ */

interface VersionCryptoLike {
  keyPresent?: boolean;
  encryptSecret(plain: unknown): string;
  decryptSecret(payload: unknown): string | null;
}

/**
 * 清理旧版本快照里的资源级 capabilities/budget 与废弃 TTS 键：
 * 需 secret.key 解密后重写 payload、content_hash、content_bytes 与 summary。
 * 缺 key/无法解密的行保持原样（读取侧仍会剥离旧字段）；全部更新在单事务内。
 */
interface LegacyVersionRow extends SqlRow {
  id: number;
  resource_id: number;
  version_no: number;
  payload_encrypted: string | null;
  content_hash: string;
}

interface LegacyPayloadUpdate {
  id: number;
  encrypted: string;
  hash: string;
  bytes: number;
  summary: string;
}

function decodeLegacyPayload(
  row: LegacyVersionRow,
  crypto: VersionCryptoLike,
): VersionPayload | null {
  let plain: string | null;
  try {
    plain = crypto.decryptSecret(row.payload_encrypted);
  } catch {
    return null;
  }
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as VersionPayload;
    if (parsed && parsed.v === VERSION_PAYLOAD_VERSION) {
      return versionPayloadHash(parsed) === row.content_hash ? parsed : null;
    }
  } catch {
    /* 损坏快照按跳过处理 */
  }
  return null;
}

function collectLegacyPayloadUpdates(
  rows: LegacyVersionRow[],
  crypto: VersionCryptoLike,
): { updates: LegacyPayloadUpdate[]; skipped: number } {
  const updates: LegacyPayloadUpdate[] = [];
  const previousByResource = new Map<number, VersionPayload | null>();
  let skipped = 0;
  for (const row of rows) {
    const resourceId = Number(row.resource_id);
    const payload = decodeLegacyPayload(row, crypto);
    if (!payload) {
      skipped += 1;
      continue;
    }
    const sanitized = sanitizeLegacyPayload(payload);
    const previous = previousByResource.get(resourceId) ?? null;
    previousByResource.set(resourceId, sanitized);
    if (versionPayloadHash(sanitized) === versionPayloadHash(payload)) continue;
    updates.push({
      id: Number(row.id),
      encrypted: crypto.encryptSecret(JSON.stringify(sanitized)),
      hash: versionPayloadHash(sanitized),
      bytes: versionContentBytes(sanitized),
      summary: JSON.stringify(computeVersionSummary(previous, sanitized) || {}),
    });
  }
  return { updates, skipped };
}

function applyLegacyPayloadUpdates(db: PlatformDatabase, updates: LegacyPayloadUpdate[]): void {
  const update = db.prepare(
    `UPDATE resource_versions
        SET payload_encrypted = ?, content_hash = ?, content_bytes = ?, summary = ?
      WHERE id = ?`,
  );
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of updates) {
      update.run(item.encrypted, item.hash, item.bytes, item.summary, item.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
}

export function cleanupLegacyVersionPayloads(
  db: PlatformDatabase,
  crypto: VersionCryptoLike,
): { updated: number; skipped: number } {
  if (crypto.keyPresent === false) return { updated: 0, skipped: 0 };
  const rows = db
    .prepare(
      `SELECT id, resource_id, version_no, payload_encrypted, content_hash
         FROM resource_versions WHERE payload_version = 1 ORDER BY resource_id ASC, version_no ASC`,
    )
    .all() as LegacyVersionRow[];
  const { updates, skipped } = collectLegacyPayloadUpdates(rows, crypto);
  if (!updates.length) return { updated: 0, skipped };
  applyLegacyPayloadUpdates(db, updates);
  return { updated: updates.length, skipped };
}
