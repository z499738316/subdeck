import { db } from '../../../db.js';
import { parsePositiveInt, splitLines, versionError } from '../shared.js';
import { changedFieldKeys, payloadFieldValue, versionPayloadHash } from '../payload/index.js';
import { buildLineDisplay, collectSensitiveKeys, redactDeepWithFlag } from '../redact/index.js';
import { decryptVersionPayload } from '../record/index.js';
import { createDiffLinesForPayload } from '../diff.js';
import { requireResource } from './resource.js';

/*
 * 资源配置版本 diff（S6-6b-2 自 src/versions.js 移出）。
 * 1 处 SQL 与 base 逐字一致；字段/行 diff、敏感键收集与 redaction 语义不变。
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

  const select = db.prepare('SELECT * FROM resource_versions WHERE id = ? AND resource_id = ?');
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
    !identical && (sensitiveKeys.length > 0 || lineResult.sensitive || fieldResult.redacted);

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
