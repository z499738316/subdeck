import { AI_MODEL_TYPES, aiModelTypeInfo } from './catalog-model-info.js';

/*
 * 非对话计量单位：与模型类型一一对应，另允许所有非对话类型按“次”计费。
 * counters 字段是 ai_usage_counters / 报表里的列名映射，避免各处手写字符串。
 */
export const AI_BILLING_UNITS: string[] = [
  'tokens',
  'characters',
  'audio_seconds',
  'images',
  'video_seconds',
  'requests',
];

interface AiBillingUnitInfoEntry {
  label: string;
  short: string;
  counter: string;
  metric: string;
  precision: number;
}

export const AI_BILLING_UNIT_INFO: Record<string, AiBillingUnitInfoEntry> = {
  tokens: {
    label: 'Token',
    short: 'Token',
    counter: 'tokens',
    metric: 'tokens',
    precision: 0,
  },
  characters: {
    label: '字符',
    short: '字符',
    counter: 'characters',
    metric: 'characters',
    precision: 0,
  },
  audio_seconds: {
    label: '音频秒',
    short: '音频秒',
    counter: 'audio_seconds',
    metric: 'audioSeconds',
    precision: 2,
  },
  images: {
    label: '张',
    short: '张',
    counter: 'images',
    metric: 'images',
    precision: 0,
  },
  video_seconds: {
    label: '视频秒',
    short: '视频秒',
    counter: 'video_seconds',
    metric: 'videoSeconds',
    precision: 2,
  },
  requests: {
    label: '次',
    short: '次',
    counter: 'requests',
    metric: 'requests',
    precision: 0,
  },
};

// 默认单位大小：每 1,000,000 token 报价、每 10,000 字符报价、每 60 秒音频报价。
export const AI_DEFAULT_UNIT_SIZES: Record<string, number> = {
  tokens: 1_000_000,
  characters: 10_000,
  audio_seconds: 60,
  images: 1,
  video_seconds: 1,
  requests: 1,
};

export function normalizeAiBillingUnit(value: unknown, fallback = 'tokens') {
  const unit = String(value ?? '').trim();
  if (AI_BILLING_UNITS.includes(unit)) return unit;
  return AI_BILLING_UNITS.includes(fallback) ? fallback : 'tokens';
}

export function aiBillingUnitInfo(unit: string) {
  return Object.hasOwn(AI_BILLING_UNIT_INFO, unit) ? AI_BILLING_UNIT_INFO[unit] : null;
}

export function aiDefaultBillingUnit(modelType: string) {
  const info = aiModelTypeInfo(modelType);
  return info?.defaultPricingUnit ?? 'tokens';
}

export function aiDefaultBillingUnitSize(modelType: string, unit: string | null = null) {
  const chosen = unit ?? aiDefaultBillingUnit(modelType);
  return AI_DEFAULT_UNIT_SIZES[chosen] ?? 1;
}

/*
 * 兼容矩阵：chat 只能用 tokens；非对话类型用自身默认计量单位，或按次。
 * 例如 tts 可选 characters / requests，asr 可选 audio_seconds / requests。
 */
export function aiBillingUnitsForModelType(modelType: string) {
  if (!AI_MODEL_TYPES.includes(modelType)) return ['tokens'];
  if (modelType === 'chat') return ['tokens'];
  const primary = aiDefaultBillingUnit(modelType);
  return primary === 'requests' ? ['requests'] : [primary, 'requests'];
}

export function aiBillingUnitCompatible(modelType: string, unit: string) {
  if (!AI_MODEL_TYPES.includes(modelType) || !AI_BILLING_UNITS.includes(unit)) return false;
  return aiBillingUnitsForModelType(modelType).includes(unit);
}
