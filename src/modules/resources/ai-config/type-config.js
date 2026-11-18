/*
 * AI 模型类型专属配置（typeConfig）归一化（S4-4 从 src/resources.js 的 normalizeAiTypeConfig 搬移）。
 *
 * 每个字段按 rule.kind 分派到单独的 normalize*Item；entry 携带 out / key / rule / value /
 * itemField / defaults / addError，校验失败时不写 out[key]（等价于原循环的 continue）。
 */
import { isPlainObject } from './common.js';
import {
  AI_TYPE_CONFIG_SPECS,
  TTS_LEGACY_TYPE_CONFIG_KEYS,
  TTS_PROVIDER_FORMATS,
  ttsTypeConfigDefaults,
} from './type-config-specs.js';

function normalizeBoolItem({ out, key, rule, value, itemField, addError }) {
  if (typeof value !== 'boolean') {
    addError(`${rule.label}必须是布尔值`, itemField);
    return;
  }
  out[key] = value;
}

function normalizeTextItem({ out, key, rule, value, itemField, defaults, addError }) {
  if (typeof value !== 'string') {
    addError(`${rule.label}必须是字符串`, itemField);
    return;
  }
  const text = value.trim();
  if (!text) {
    if (defaults[key] !== undefined) out[key] = defaults[key];
    return;
  }
  if (Array.from(text).length > rule.maxLength) {
    addError(`${rule.label}不能超过 ${rule.maxLength} 个字符`, itemField);
    return;
  }
  // eslint-disable-next-line no-control-regex -- 有意拒绝 C0 控制字符和 DEL
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    addError(`${rule.label}不能包含控制字符`, itemField);
    return;
  }
  if (rule.pattern && !rule.pattern.test(text)) {
    addError(rule.patternMessage || `${rule.label}格式不正确`, itemField);
    return;
  }
  out[key] = text;
}

function normalizeSelectItem({ out, key, rule, value, itemField, addError }) {
  const text = String(value).trim().toLowerCase();
  const picked = rule.values.find((item) => String(item) === text);
  if (picked === undefined) {
    addError(
      `${rule.label}「${text || '空值'}」不受支持；可选：${rule.values.join(' / ')}`,
      itemField,
    );
    return;
  }
  out[key] = picked;
}

function normalizeIntItem({ out, key, rule, value, itemField, addError }) {
  const number = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(number)) {
    addError(`${rule.label}必须是整数`, itemField);
    return;
  }
  if (number < rule.min || number > rule.max) {
    addError(`${rule.label}必须在 ${rule.min}–${rule.max} 之间`, itemField);
    return;
  }
  out[key] = number;
}

function normalizeStringListItem({ out, key, rule, value, itemField, addError }) {
  const list = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') {
      addError(`${rule.label}只能包含字符串`, itemField);
      continue;
    }
    const text = item.trim();
    if (!text) continue;
    if (Array.from(text).length > rule.maxLength) {
      addError(`${rule.label}的每一项不能超过 ${rule.maxLength} 个字符`, itemField);
      continue;
    }
    if (seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  if (rule.maxItems && list.length > rule.maxItems) {
    addError(`${rule.label}最多 ${rule.maxItems} 项`, itemField);
  }
  out[key] = list;
}

function normalizeEnumListItem({ out, key, rule, value, itemField, addError }) {
  const list = [];
  const seen = new Set();
  for (const item of value) {
    const text = String(item ?? '')
      .trim()
      .toLowerCase();
    if (!rule.values.includes(text)) {
      addError(
        `${rule.label}「${text || '空值'}」不支持；可选：${rule.values.join(' / ')}`,
        itemField,
      );
      continue;
    }
    if (seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  out[key] = list;
}

function normalizeIntListItem({ out, key, rule, value, itemField, addError }) {
  const list = [];
  const seen = new Set();
  for (const item of value) {
    const number = typeof item === 'number' ? item : Number(String(item).trim());
    if (!Number.isInteger(number) || number < rule.min || number > rule.max) {
      addError(`${rule.label}「${item}」必须是 ${rule.min}–${rule.max} 的整数`, itemField);
      continue;
    }
    if (seen.has(number)) continue;
    seen.add(number);
    list.push(number);
  }
  if (rule.maxItems && list.length > rule.maxItems) {
    addError(`${rule.label}最多 ${rule.maxItems} 项`, itemField);
  }
  out[key] = list;
}

function normalizeTypeConfigItem(entry) {
  const { out, key, rule, value, itemField, defaults, addError } = entry;
  if (value === undefined || value === null || value === '') {
    // 布尔开关缺省为关闭；其余字段只有明确选择 provider 后才补默认值，
    // 未选择 provider 时由下方 TTS 必填校验拒绝保存。
    if (rule.kind === 'bool') out[key] = false;
    else if (defaults[key] !== undefined) out[key] = defaults[key];
    return;
  }
  if (rule.kind === 'bool') return normalizeBoolItem(entry);
  if (rule.kind === 'text') return normalizeTextItem(entry);
  if (rule.kind === 'select') return normalizeSelectItem(entry);
  if (rule.kind === 'int') return normalizeIntItem(entry);
  if (!Array.isArray(value)) {
    addError(`${rule.label}必须是数组`, itemField);
    return;
  }
  if (rule.kind === 'stringList') return normalizeStringListItem(entry);
  if (rule.kind === 'enumList') return normalizeEnumListItem(entry);
  if (rule.kind === 'intList') normalizeIntListItem(entry);
}

function checkTtsLegacyKeys(rawTypeConfig, field, addError) {
  // 携带旧字段的保存请求明确 400，不静默忽略后报告成功。
  for (const legacyKey of TTS_LEGACY_TYPE_CONFIG_KEYS) {
    if (Object.hasOwn(rawTypeConfig, legacyKey)) {
      addError(
        `字段「${legacyKey}」已废弃；请改用 defaultVoice / format / sampleRate`,
        `${field}.${legacyKey}`,
      );
    }
  }
}

function checkTtsTypeConfig(out, modelType, field, addError) {
  if (modelType === 'tts' && !out.provider) {
    addError('请选择上游供应商（provider）', `${field}.provider`);
  }
  if (modelType === 'tts' && typeof out.provider === 'string' && typeof out.format === 'string') {
    const allowed = TTS_PROVIDER_FORMATS[out.provider];
    if (allowed && !allowed.includes(out.format)) {
      addError(
        `默认格式「${out.format}」不受当前上游供应商支持；可选：${allowed.join(' / ')}`,
        `${field}.format`,
      );
    }
  }
}

export function normalizeAiTypeConfig(rawTypeConfig, existingAi, modelType, addError) {
  const field = 'ai.typeConfig';
  let source;
  if (rawTypeConfig === undefined) {
    source = existingAi?.typeConfig;
  } else {
    source = rawTypeConfig;
  }
  if (source === undefined || source === null) return {};
  if (!isPlainObject(source)) {
    addError('类型专属配置必须是 JSON 对象', field);
    return {};
  }
  const effectiveSource = source;
  if (modelType === 'tts' && isPlainObject(rawTypeConfig)) {
    checkTtsLegacyKeys(rawTypeConfig, field, addError);
  }
  const spec = Object.hasOwn(AI_TYPE_CONFIG_SPECS, modelType)
    ? AI_TYPE_CONFIG_SPECS[modelType]
    : {};
  const defaults = modelType === 'tts' ? ttsTypeConfigDefaults(effectiveSource) : {};
  const out = {};
  for (const [key, rule] of Object.entries(spec)) {
    const value = effectiveSource[key];
    const itemField = `${field}.${key}`;
    normalizeTypeConfigItem({ out, key, rule, value, itemField, defaults, addError });
  }
  checkTtsTypeConfig(out, modelType, field, addError);
  return out;
}
