import { db, findResourceById } from './db.js';
import { readVersionRetention } from './settings.js';
import {
  logVersionError,
  parsePositiveInt,
  splitLines,
  VERSION_NOTE,
  VERSION_PAYLOAD_VERSION,
  VERSIONED_KINDS,
  versionError,
} from './modules/versions/shared.js';
import {
  aiFlagsForPayload,
  buildVersionPayload,
  changedFieldKeys,
  clonePlainObject,
  normalizePayloadKind,
  payloadFieldValue,
  versionPayloadHash,
} from './modules/versions/payload/index.js';
import {
  buildLineDisplay,
  collectSensitiveKeys,
  redactDeepWithFlag,
} from './modules/versions/redact/index.js';
import { computeVersionSummary } from './modules/versions/summary/index.js';
import {
  buildVersionRow,
  decryptVersionPayload,
  insertVersionRow,
  latestVersionRow,
  rowToVersionMeta,
} from './modules/versions/record/index.js';
import { cleanupResourceVersions } from './modules/versions/retention/index.js';
import { createDiffLinesForPayload } from './modules/versions/diff.js';
import { createRestoreResourceVersion } from './modules/versions/restore.js';

/*
 * D6 资源配置版本历史（1.27.0）。
 *
 * 设计要点：
 * - 只有 6 类资源进入版本历史：规则、TVBox、书源合集、订阅清单、AI 模型、
 *   通用文件；聚合、代理订阅、设置、通知渠道不记录。
 * - payload 只包含版本化字段，整体 AES-256-GCM 加密后落库；表的其他列
 *   仅保存计数、哈希、来源与中文无关的摘要，任何列表/日志接口都不返回密文。
 * - 版本写入失败不影响已经成功的保存/同步主流程，调用方只拿到 warning。
 * - 恢复在一个 SQLite 事务内完成内容更新 + 新版本写入，失败整体回滚。
 */

const FIELD_LABELS = {
  behavior: '规则行为',
  format: '输出格式',
  protocol: '协议',
  endpoints: '端点',
  modelType: '模型类型',
  capabilities: '能力',
  typeConfig: '类型专属配置',
  limits: '通用限制',
  baseUrl: '接口地址',
  model: '模型',
  auth: '鉴权方式',
  thinkingPolicy: 'thinking 策略',
  allowPrivate: '允许局域网',
  pricing: '计费',
  'pricing.mode': '计费方式',
  'pricing.expression': '计费表达式',
  'pricing.unit': '计费单位',
  'pricing.unitSize': '单位数量',
  'pricing.unitPrice': '单位单价',
};

/* ------------------------------------------------------------------ */
/* 列表                                                                */
/* ------------------------------------------------------------------ */

function currentVersionForResource(resource) {
  if (!resource || !VERSIONED_KINDS.has(normalizePayloadKind(resource))) return null;
  const hash = versionPayloadHash(buildVersionPayload(resource));
  return (
    db
      .prepare(
        `SELECT id, version_no FROM resource_versions
          WHERE resource_id = ? AND content_hash = ? AND payload_version = ?
          ORDER BY version_no DESC
          LIMIT 1`
      )
      .get(resource.id, hash, VERSION_PAYLOAD_VERSION) || null
  );
}

function requireResource(resourceId) {
  const id = parsePositiveInt(resourceId);
  if (id === null) throw versionError(400, 'invalid_parameter', '请求参数无效');
  const resource = findResourceById(id);
  if (!resource) throw versionError(404, 'resource_not_found', '资源不存在或已删除');
  return resource;
}

export function listResourceVersions(resourceId, { page, pageSize } = {}) {
  const resource = requireResource(resourceId);
  const pageValue = parsePositiveInt(page, 1);
  const sizeValue = parsePositiveInt(pageSize, 20);
  if (pageValue === null || sizeValue === null || sizeValue > 200) {
    throw versionError(400, 'invalid_parameter', '请求参数无效');
  }

  const total = Number(
    db
      .prepare('SELECT COUNT(*) AS count FROM resource_versions WHERE resource_id = ?')
      .get(resource.id).count
  ) || 0;
  const rows = db
    .prepare(
      `SELECT * FROM resource_versions
        WHERE resource_id = ?
        ORDER BY version_no DESC
        LIMIT ? OFFSET ?`
    )
    .all(resource.id, sizeValue, (pageValue - 1) * sizeValue);
  const current = currentVersionForResource(resource);
  const currentVersionNo = current ? Number(current.version_no) : null;
  const items = rows.map((row) => {
    const meta = rowToVersionMeta({
      ...row,
      is_current: currentVersionNo !== null && Number(row.version_no) === currentVersionNo,
    });
    return meta;
  });
  const retention = readVersionRetention();

  return {
    items,
    page: pageValue,
    pageSize: sizeValue,
    total,
    hasMore: pageValue * sizeValue < total,
    currentVersionId: current ? Number(current.id) : null,
    currentVersionNo,
    retention,
    note: VERSION_NOTE,
  };
}

/* ------------------------------------------------------------------ */
/* Diff                                                                */
/* ------------------------------------------------------------------ */

function versionMetaForDiff(row) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    source: row.source,
    actor: row.actor || '',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: row.content_hash,
  };
}

function buildFieldDiff(fromPayload, toPayload) {
  const keys = changedFieldKeys(fromPayload, toPayload);
  const fields = [];
  let redacted = false;
  for (const key of keys) {
    const fromValue = payloadFieldValue(fromPayload, key);
    const toValue = payloadFieldValue(toPayload, key);
    const oldResult = redactDeepWithFlag(fromValue ?? null);
    const newResult = redactDeepWithFlag(toValue ?? null);
    redacted = redacted || oldResult.changed || newResult.changed;
    fields.push({
      key,
      label: FIELD_LABELS[key] || key,
      oldValue: oldResult.value,
      newValue: newResult.value,
    });
  }
  return { fields, redacted };
}

const diffLinesForPayload = createDiffLinesForPayload({ splitLines, buildLineDisplay });

export function diffResourceVersions(resourceId, fromId, toId) {
  const resource = requireResource(resourceId);
  const fromValue = parsePositiveInt(fromId);
  const toValue = parsePositiveInt(toId);
  if (fromValue === null || toValue === null) {
    throw versionError(400, 'invalid_parameter', '请求参数无效');
  }

  const select = db.prepare(
    'SELECT * FROM resource_versions WHERE id = ? AND resource_id = ?'
  );
  const fromRow = select.get(fromValue, resource.id);
  const toRow = select.get(toValue, resource.id);
  if (!fromRow || !toRow) {
    throw versionError(404, 'version_not_found', '该版本不存在或已被保留策略清理');
  }
  if (Number(fromRow.version_no) >= Number(toRow.version_no)) {
    throw versionError(400, 'invalid_range', '请选择两个不同版本，且旧版本在前');
  }

  const fromPayload = decryptVersionPayload(fromRow);
  const toPayload = decryptVersionPayload(toRow);
  if (!fromPayload || !toPayload || fromPayload.kind !== toPayload.kind) {
    throw versionError(422, 'payload_invalid', '版本内容校验失败，当前内容未改变');
  }

  const fromHash = versionPayloadHash(fromPayload);
  const toHash = versionPayloadHash(toPayload);
  const identical = fromHash === toHash;
  const fieldResult = identical
    ? { fields: [], redacted: false }
    : buildFieldDiff(fromPayload, toPayload);
  const lineResult = identical
    ? { lines: [], addedLines: 0, removedLines: 0, truncated: false, sensitive: false }
    : diffLinesForPayload(fromPayload, toPayload);
  const sensitiveKeys = identical ? [] : collectSensitiveKeys(fromPayload, toPayload);
  const redactionApplied =
    !identical &&
    (sensitiveKeys.length > 0 || lineResult.sensitive || fieldResult.redacted);

  return {
    from: versionMetaForDiff(fromRow),
    to: versionMetaForDiff(toRow),
    identical,
    truncated: lineResult.truncated,
    fields: fieldResult.fields,
    lines: lineResult.lines,
    counts: {
      addedLines: lineResult.addedLines,
      removedLines: lineResult.removedLines,
      changedFields: fieldResult.fields.length,
    },
    redaction: {
      applied: redactionApplied,
      sensitiveKeys,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 恢复                                                                */
/* ------------------------------------------------------------------ */

export const restoreResourceVersion = createRestoreResourceVersion(Object.freeze({
  requireResource,
  parsePositiveInt,
  versionError,
  decryptVersionPayload,
  normalizePayloadKind,
  VERSIONED_KINDS,
  buildVersionPayload,
  versionPayloadHash,
  aiFlagsForPayload,
  clonePlainObject,
  latestVersionRow,
  computeVersionSummary,
  buildVersionRow,
  insertVersionRow,
  rowToVersionMeta,
  logVersionError,
  cleanupResourceVersions,
}));

/* ------------------------------------------------------------------ */
/* 公共导出（显式 re-export，禁止 export *）                          */
/* ------------------------------------------------------------------ */

export {
  VERSION_NOTE,
  VERSION_PAYLOAD_VERSION,
  VERSION_SOURCE_LABELS,
  VERSION_SOURCES,
  VERSIONED_KINDS,
} from './modules/versions/shared.js';
export {
  aiFlagsForPayload,
  buildVersionPayload,
  versionContentBytes,
  versionPayloadHash,
} from './modules/versions/payload/index.js';
export { redactUrlsInText } from './modules/versions/redact/index.js';
export { computeVersionSummary } from './modules/versions/summary/index.js';
export { recordResourceVersion, recordVersionSafe } from './modules/versions/record/index.js';
export {
  cleanupAllResourceVersions,
  cleanupResourceVersions,
  startVersionRetention,
  stopVersionRetention,
} from './modules/versions/retention/index.js';
