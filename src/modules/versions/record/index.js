/*
 * 资源版本行与写入域（S6-2 自 src/versions.js 原样移出）。
 * 加密/哈希/摘要顺序与写入失败降级保持不变；日志只带 resourceId/action/error 名。
 */
import { db } from '../../../db.js';
import { decryptSecret, encryptSecret } from '../../../infra/crypto.js';
import {
  aiFlagsForPayload,
  buildVersionPayload,
  normalizePayloadKind,
  versionContentBytes,
  versionPayloadHash,
} from '../payload/index.js';
import { cleanupResourceVersions } from '../retention/index.js';
import {
  logVersionError,
  VERSION_PAYLOAD_VERSION,
  VERSION_SOURCES,
  VERSIONED_KINDS,
  versionLogger,
} from '../shared.js';
import { computeVersionSummary } from '../summary/index.js';

function parseSummary(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseAiFlags(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      allowPrivate: Boolean(parsed.allowPrivate),
      requiresAuth: Boolean(parsed.requiresAuth),
    };
  } catch {
    return null;
  }
}

export function rowToVersionMeta(row) {
  return {
    id: Number(row.id),
    resourceId: Number(row.resource_id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source,
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash,
    summary: parseSummary(row.summary),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    payloadVersion: Number(row.payload_version) || 1,
    isCurrent: Boolean(row.is_current),
    aiFlags: parseAiFlags(row.ai_flags),
  };
}

export function decryptVersionPayload(row) {
  if (!row || Number(row.payload_version) !== VERSION_PAYLOAD_VERSION) return null;
  const plain = decryptSecret(row.payload_encrypted);
  if (plain === null) return null;
  let payload;
  try {
    payload = JSON.parse(plain);
  } catch {
    return null;
  }
  if (!payload || payload.v !== VERSION_PAYLOAD_VERSION) return null;
  if (versionPayloadHash(payload) !== row.content_hash) return null;
  return payload;
}

export function latestVersionRow(resourceId) {
  return db
    .prepare(
      `SELECT * FROM resource_versions
        WHERE resource_id = ?
        ORDER BY version_no DESC
        LIMIT 1`,
    )
    .get(Number(resourceId));
}

export function buildVersionRow({
  resourceId,
  versionNo,
  createdAt,
  actor,
  source,
  payload,
  summary,
  restoredFromVersionNo = null,
}) {
  return {
    resource_id: Number(resourceId),
    version_no: versionNo,
    created_at: createdAt,
    actor: String(actor || ''),
    source: VERSION_SOURCES.includes(source) ? source : 'manual',
    content_bytes: versionContentBytes(payload),
    content_hash: versionPayloadHash(payload),
    summary: JSON.stringify(summary || {}),
    restored_from_version_no: restoredFromVersionNo,
    payload_version: VERSION_PAYLOAD_VERSION,
    ai_flags: payload.kind === 'ai_model' ? JSON.stringify(aiFlagsForPayload(payload)) : null,
    payload_encrypted: encryptSecret(JSON.stringify(payload)),
  };
}

export function insertVersionRow(row) {
  const result = db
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

/**
 * 为资源生成一个新版本。只有“相对更新前内容”没有变化时才跳过。
 *
 * 不能只和最新已记录版本的哈希比较：如果上一次写入版本失败，内容 B 已生效但
 * 没有版本，随后内容又改回 A，最新已记录版本仍是 A，仅比较历史会误判“无变化”
 * 而漏记 B→A。调用方传入 previousResource（更新前的资源）时以它为准；
 * 没有 previousResource（创建/复制等）才退化为与最新版本比较。
 */
export function recordResourceVersion(
  resource,
  {
    source = 'manual',
    actor = 'admin',
    previousResource = null,
    restoredFromVersionNo = null,
    now = new Date().toISOString(),
  } = {},
) {
  const kind = normalizePayloadKind(resource);
  if (!VERSIONED_KINDS.has(kind)) {
    return { created: false, skipped: 'unsupported' };
  }
  const payload = buildVersionPayload(resource);
  const contentHash = versionPayloadHash(payload);
  const previousPayload = previousResource ? buildVersionPayload(previousResource) : null;
  if (previousPayload && versionPayloadHash(previousPayload) === contentHash) {
    return { created: false, skipped: 'unchanged' };
  }
  const latest = latestVersionRow(resource.id);
  if (!previousPayload && latest && latest.content_hash === contentHash) {
    return { created: false, skipped: 'unchanged' };
  }

  const summary = computeVersionSummary(previousPayload || decryptVersionPayload(latest), payload);
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const row = buildVersionRow({
    resourceId: resource.id,
    versionNo,
    createdAt: now,
    actor,
    source,
    payload,
    summary,
    restoredFromVersionNo: source === 'restore' ? restoredFromVersionNo : null,
  });
  const id = insertVersionRow(row);
  const meta = rowToVersionMeta({
    ...row,
    id,
    is_current: true,
  });
  return { created: true, skipped: '', version: meta };
}

/** 保存主流程使用：版本写入/清理失败只记录日志并返回 warning，不抛异常。 */
export function recordVersionSafe(resource, { logger = versionLogger, ...options } = {}) {
  try {
    const result = recordResourceVersion(resource, options);
    if (result.created) {
      try {
        cleanupResourceVersions(resource.id);
      } catch (err) {
        logVersionError('清理失败', resource.id, err, logger);
      }
    }
    return result;
  } catch (err) {
    logVersionError('写入失败', resource.id, err, logger);
    return {
      created: false,
      skipped: 'failed',
      warning: '本次保存未生成版本',
    };
  }
}
