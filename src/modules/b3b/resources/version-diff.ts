/* B3b 资源版本 diff 展示与字段差异（纯工具，不读写 db）。 */
import { changedFieldKeys, payloadFieldValue } from './versions-service.js';
import { buildLineDisplay, redactDeepWithFlag } from './versions-service.js';
import { createDiffLinesForPayload } from './versions-service.js';
import { splitLines } from './versions-service.js';
import type { VersionPayload } from './versions/payload.js';

export interface VersionMetaRow {
  id?: unknown;
  version_no?: unknown;
  created_at?: unknown;
  source?: unknown;
  content_hash?: unknown;
}

export interface FieldDiff {
  key: string;
  label: string;
  oldValue: unknown;
  newValue: unknown;
  redacted: boolean;
}

export function versionMetaForDiff(row: VersionMetaRow) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    source: row.source,
    contentHash: row.content_hash,
  };
}

const FIELD_LABELS: Record<string, string> = {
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

function aiModelsSummary(value: unknown) {
  if (!Array.isArray(value)) return value;
  return `${value.length} 个：${value
    .map((item) => {
      const name = String(item?.model ?? '');
      const mappings = Array.isArray(item?.mappings)
        ? item.mappings.map(String).filter(Boolean)
        : [name].filter(Boolean);
      const label = `${name || '未命名'}${mappings.length ? ` → ${mappings.join('/')}` : ''}`;
      return item?.enabled === false ? `${label}（停用）` : label;
    })
    .join('、')}`;
}

export function buildFieldDiff(
  fromPayload: VersionPayload | null | undefined,
  toPayload: VersionPayload | null | undefined,
): FieldDiff[] {
  const fields = [];
  for (const key of changedFieldKeys(fromPayload, toPayload)) {
    const oldRaw = payloadFieldValue(fromPayload, key);
    const newRaw = payloadFieldValue(toPayload, key);
    const oldResult = redactDeepWithFlag(
      key === 'models' ? aiModelsSummary(oldRaw) : (oldRaw ?? null),
    );
    const newResult = redactDeepWithFlag(
      key === 'models' ? aiModelsSummary(newRaw) : (newRaw ?? null),
    );
    fields.push({
      key,
      label: FIELD_LABELS[key] || key,
      oldValue: oldResult.value,
      newValue: newResult.value,
      redacted: oldResult.changed || newResult.changed,
    });
  }
  return fields;
}

export const diffLinesForPayload = createDiffLinesForPayload({ splitLines, buildLineDisplay });
