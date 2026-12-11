/*
 * AI 模型通用限制与能力白名单归一化（S4-4 从 src/resources.js 搬移，函数体未改）。
 */
import {
  AI_MODEL_CAPABILITIES,
  aiCapabilityInfo,
  aiModelTypeInfo,
} from '../../../../shared/ai/protocol/index.js';
import { isPlainObject } from './common.js';
import type { AiAddError } from './endpoint-fields.js';

/** existing 侧只需 limits/capabilities 两个读取回退字段。 */
type AiFieldsExisting = {
  limits?: unknown;
  capabilities?: unknown;
  [key: string]: unknown;
};

export function normalizeAiLimits(
  rawLimits: unknown,
  existingAi: AiFieldsExisting | null | undefined,
  addError: AiAddError,
) {
  const field = 'ai.limits';
  const source = rawLimits === undefined ? existingAi?.limits : rawLimits;
  if (source === undefined || source === null) return {};
  if (!isPlainObject(source)) {
    addError('通用限制必须是 JSON 对象', field);
    return {};
  }
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key)) {
      addError(`通用限制的字段名「${key}」不合法`, field);
      continue;
    }
    if (value === null || value === undefined || value === '') continue;
    const number = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isInteger(number) || number < 0) {
      addError(`通用限制「${key}」必须是非负整数`, `${field}.${key}`);
      continue;
    }
    out[key] = number;
  }
  return out;
}

export function normalizeAiCapabilities(
  rawCapabilities: unknown,
  existingAi: AiFieldsExisting | null | undefined,
  modelType: string,
  addError: AiAddError,
) {
  const field = 'ai.capabilities';
  const source = rawCapabilities === undefined ? existingAi?.capabilities : rawCapabilities;
  if (source === undefined || source === null) return [];
  if (!Array.isArray(source)) {
    addError('模型能力必须是数组', field);
    return [];
  }
  const list: string[] = [];
  const seen = new Set<string>();
  for (const item of source) {
    const value = typeof item === 'string' ? item.trim() : '';
    if (!AI_MODEL_CAPABILITIES.includes(value)) {
      addError(`未知的模型能力「${value || String(item)}」`, field);
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    list.push(value);
  }
  const info = aiModelTypeInfo(modelType);
  const allowed = new Set(info?.allowedCapabilities || AI_MODEL_CAPABILITIES);
  const invalid = list.filter((item) => !allowed.has(item));
  if (invalid.length) {
    // Q2：非法能力拒绝保存，不做静默过滤；旧数据保留展示，保存前要求取消。
    const labels = invalid.map((item) => aiCapabilityInfo(item)?.label || item);
    addError(
      `模型类型「${info?.label || modelType}」不支持能力：${labels.join('、')}；请取消选择后再保存`,
      field,
    );
  }
  return list;
}
