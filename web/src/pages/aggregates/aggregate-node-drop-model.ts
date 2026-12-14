/*
 * 订阅聚合「节点骤降通知」表单（4.9.0）：
 * 编辑值以字符串保存、提交转数字；仅开启时校验，关闭时保留值不阻断保存。
 */
import type { JsonObject } from './aggregate-types';

export interface NodeDropForm {
  enabled: boolean;
  minCount: string;
  minPercent: string;
  cooldownHours: string;
}

export interface NodeDropFieldErrors {
  minCount?: string;
  minPercent?: string;
  cooldownHours?: string;
}

type NodeDropNumberKey = 'minCount' | 'minPercent' | 'cooldownHours';

interface NodeDropFieldSpec {
  key: NodeDropNumberKey;
  min: number;
  max: number;
  fallback: number;
  message: string;
}

const NODE_DROP_FIELDS: readonly NodeDropFieldSpec[] = [
  {
    key: 'minCount',
    min: 1,
    max: 10000,
    fallback: 5,
    message: '最少减少节点数需为 1–10000 的整数。',
  },
  {
    key: 'minPercent',
    min: 1,
    max: 100,
    fallback: 20,
    message: '最少减少比例需为 1–100% 的整数。',
  },
  {
    key: 'cooldownHours',
    min: 1,
    max: 168,
    fallback: 6,
    message: '通知冷却需为 1–168 小时的整数。',
  },
];

export function defaultNodeDrop(): NodeDropForm {
  return { enabled: false, minCount: '5', minPercent: '20', cooldownHours: '6' };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseInteger(value: unknown, spec: NodeDropFieldSpec): number | null {
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (text === '') return null;
  const number = Number(text);
  if (!Number.isInteger(number) || number < spec.min || number > spec.max) return null;
  return number;
}

/** 回读已存配置：缺失或非法值回落默认（5/20/6），enabled 仅 true 视为开。 */
export function nodeDropFromConfig(raw: unknown): NodeDropForm {
  const source = asRecord(raw);
  const form = defaultNodeDrop();
  form.enabled = source.enabled === true;
  for (const spec of NODE_DROP_FIELDS) {
    form[spec.key] = String(parseInteger(source[spec.key], spec) ?? spec.fallback);
  }
  return form;
}

function payloadNumber(text: string, fallback: number): number {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : fallback;
}

/** 保存为数字；非法文本回落默认（关闭时服务端同样回落，不阻断保存）。 */
export function nodeDropPayload(form: NodeDropForm): JsonObject {
  return {
    enabled: form.enabled,
    minCount: payloadNumber(form.minCount, 5),
    minPercent: payloadNumber(form.minPercent, 20),
    cooldownHours: payloadNumber(form.cooldownHours, 6),
  };
}

/** 字段错误仅在开启时产生；空、非整数、越界都报错。 */
export function nodeDropFieldErrors(form: NodeDropForm): NodeDropFieldErrors {
  if (!form.enabled) return {};
  const errors: NodeDropFieldErrors = {};
  for (const spec of NODE_DROP_FIELDS) {
    if (parseInteger(form[spec.key], spec) === null) errors[spec.key] = spec.message;
  }
  return errors;
}

/** 动态摘要：三项都合法时给出当前阈值，否则说明需要两项同时满足。 */
export function nodeDropSummaryText(form: NodeDropForm): string {
  const [minCount, minPercent, cooldownHours] = NODE_DROP_FIELDS.map((spec) =>
    parseInteger(form[spec.key], spec),
  );
  if (minCount === null || minPercent === null || cooldownHours === null) {
    return '两项同时满足才通知。';
  }
  return `减少 ≥${minCount} 个且 ≥${minPercent}% 时通知；${cooldownHours} 小时内最多 1 条。`;
}
