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

const SELECT_VERSION = 'SELECT * FROM resource_versions WHERE';

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value || '');
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function rowToVersionMeta(row, { isCurrent = false } = {}) {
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

function decryptVersionPayload(ctx, row) {
  if (!row || Number(row.payload_version) !== VERSION_PAYLOAD_VERSION) return null;
  const plain = ctx.crypto.decryptSecret(row.payload_encrypted);
  if (plain === null) return null;
  const payload = parseJson(plain, null);
  if (!payload || payload.v !== VERSION_PAYLOAD_VERSION) return null;
  return versionPayloadHash(payload) === row.content_hash ? payload : null;
}

function latestRow(ctx, resourceId) {
  return (
    ctx.db
      .prepare(`${SELECT_VERSION} resource_id = ? ORDER BY version_no DESC LIMIT 1`)
      .get(Number(resourceId)) || null
  );
}

function buildRow(ctx, row) {
  const payload = row.payload;
  return {
    resource_id: Number(row.resourceId),
    version_no: row.versionNo,
    created_at: row.createdAt,
    actor: String(row.actor || ''),
    source: VERSION_SOURCES.includes(row.source) ? row.source : 'manual',
    content_bytes: versionContentBytes(payload),
    content_hash: versionPayloadHash(payload),
    summary: JSON.stringify(row.summary || {}),
    restored_from_version_no: row.restoredFromVersionNo,
    payload_version: VERSION_PAYLOAD_VERSION,
    ai_flags: payload.kind === 'ai_model' ? JSON.stringify(aiFlagsForPayload(payload)) : null,
    payload_encrypted: ctx.crypto.encryptSecret(JSON.stringify(payload)),
  };
}

function insertRow(ctx, row) {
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

function record(ctx, resource, options = {}) {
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

function cleanup(ctx, resourceId) {
  const id = parsePositiveInt(resourceId);
  if (id === null) return 0;
  const retention = readVersionRetention(ctx.db);
  const cutoff = new Date(ctx.clock() - retention.days * 86400_000).toISOString();
  const rows = ctx.db.prepare(`${SELECT_VERSION} resource_id = ? ORDER BY version_no DESC`).all(id);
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

function recordSafe(ctx, resource, options = {}) {
  try {
    const result = record(ctx, resource, options);
    if (result.created) {
      try {
        cleanup(ctx, resource.id);
      } catch (err) {
        logVersionError('清理失败', resource.id, err);
      }
    }
    return result;
  } catch (err) {
    logVersionError('写入失败', resource.id, err);
    return { created: false, skipped: 'failed', warning: '本次保存未生成版本' };
  }
}

function requireResourceRow(ctx, resourceId) {
  const id = parsePositiveInt(resourceId);
  if (id === null) throw versionError(400, 'invalid_parameter', '请求参数无效');
  const row = findResourceRow(ctx.db, id);
  if (!row) throw versionError(404, 'resource_not_found', '资源不存在或已删除');
  return row;
}

function toResource(ctx, row) {
  return resourceView(row, { includeContent: true, hasKey: enabledKeyCount(ctx.db, row.id) > 0 });
}

function currentVersionRow(ctx, resource) {
  if (!VERSIONED_KINDS.has(normalizePayloadKind(resource))) return null;
  const hash = versionPayloadHash(buildVersionPayload(resource));
  return (
    ctx.db
      .prepare(
        `${SELECT_VERSION} resource_id = ? AND content_hash = ? AND payload_version = ?
         ORDER BY version_no DESC LIMIT 1`,
      )
      .get(resource.id, hash, VERSION_PAYLOAD_VERSION) || null
  );
}

function list(ctx, resourceId, { page = 1, pageSize = 50 } = {}) {
  const resource = toResource(ctx, requireResourceRow(ctx, resourceId));
  const total = Number(
    ctx.db
      .prepare('SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?')
      .get(resource.id).n,
  );
  const rows = ctx.db
    .prepare(`${SELECT_VERSION} resource_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?`)
    .all(resource.id, pageSize, (page - 1) * pageSize);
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

function diff(ctx, resourceId, fromId, toId) {
  const row = requireResourceRow(ctx, resourceId);
  const fromValue = parsePositiveInt(fromId);
  const toValue = parsePositiveInt(toId);
  if (fromValue === null || toValue === null) {
    throw versionError(422, 'invalid_range', '请选择两个不同版本，且旧版本在前');
  }
  const select = ctx.db.prepare(`${SELECT_VERSION} id = ? AND resource_id = ?`);
  const fromRow = select.get(fromValue, row.id);
  const toRow = select.get(toValue, row.id);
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

function restoreDeps(ctx) {
  return {
    db: ctx.db,
    findResourceRowById: (id) => findResourceRow(ctx.db, id),
    rowToResource: (rawRow) => (rawRow ? toResource(ctx, rawRow) : null),
    requireResource: (id) => toResource(ctx, requireResourceRow(ctx, id)),
    parsePositiveInt,
    versionError,
    decryptVersionPayload: (row) => decryptVersionPayload(ctx, row),
    normalizePayloadKind,
    VERSIONED_KINDS,
    buildVersionPayload,
    versionPayloadHash,
    aiFlagsForPayload,
    clonePlainObject,
    latestVersionRow: (id) => latestRow(ctx, id),
    computeVersionSummary,
    buildVersionRow: (row) => buildRow(ctx, row),
    insertVersionRow: (row) => insertRow(ctx, row),
    rowToVersionMeta,
    logVersionError,
    cleanupResourceVersions: (id) => cleanup(ctx, id),
  };
}

export function createVersionStore({ db, crypto, clock = Date.now }) {
  const ctx = { db, crypto, clock };
  const restore = createRestoreResourceVersion(restoreDeps(ctx));
  return {
    record: (resource, options) => record(ctx, resource, options),
    recordSafe: (resource, options) => recordSafe(ctx, resource, options),
    list: (id, options) => list(ctx, id, options),
    diff: (id, from, to) => diff(ctx, id, from, to),
    cleanup: (id) => cleanup(ctx, id),
    restore: (id, versionId, { revision, actor }) => restore(id, versionId, { revision, actor }),
  };
}
