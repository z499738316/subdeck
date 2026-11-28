import { db } from '../../../db.js';
import { aiEndpointInfo, aiEndpointSemantic } from '../../../shared/ai/protocol/index.js';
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
  models: '模型列表',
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

/* 端点类型短标签：内置/可识别类型用目录短名（Chat/Responses…），其余用原始类型名。 */
function endpointTypeLabel(type) {
  const text = String(type ?? '').trim();
  if (!text) return '';
  return aiEndpointInfo(aiEndpointSemantic({ type: text }) || text)?.short || text;
}

/** 模型行的端点类型（原始行端点，按类型去重、保留首次顺序）。 */
function rowEndpointTypes(item) {
  const endpoints = Array.isArray(item?.endpoints) ? item.endpoints : [];
  const types = [];
  const seen = new Set();
  for (const endpoint of endpoints) {
    const type = String(endpoint?.type ?? '').trim();
    if (!type || seen.has(type.toLowerCase())) continue;
    seen.add(type.toLowerCase());
    types.push(type);
  }
  return types;
}

/* 模型列表 diff 的最小可读摘要：数量 + 上游名 + 对外名 + 行端点类型 + 停用标注。
   端点类型让单模型端点变化可见，且不新增重复的「端点」行。 */
function aiModelsSummary(value) {
  if (!Array.isArray(value)) return value;
  const parts = value.map((item) => {
    const name = String(item?.model ?? '');
    const mappings = Array.isArray(item?.mappings)
      ? item.mappings.map((mapping) => String(mapping)).filter(Boolean)
      : [name].filter(Boolean);
    const mappingText = mappings.length ? ` → ${mappings.join('/')}` : '';
    let label = `${name || '未命名'}${mappingText}`;
    const types = rowEndpointTypes(item).map(endpointTypeLabel).filter(Boolean);
    if (types.length) label += `（${types.join('/')}）`;
    return item?.enabled === false ? `${label}（停用）` : label;
  });
  return `${value.length} 个：${parts.join('、')}`;
}

function fieldValueForDiff(key, value) {
  return key === 'models' ? aiModelsSummary(value) : value;
}

function buildFieldDiff(fromPayload, toPayload) {
  const keys = changedFieldKeys(fromPayload, toPayload);
  const fields = [];
  let redacted = false;
  for (const key of keys) {
    const fromValue = fieldValueForDiff(key, payloadFieldValue(fromPayload, key));
    const toValue = fieldValueForDiff(key, payloadFieldValue(toPayload, key));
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
