/*
 * AI 失败链路归因展示枚举中文映射（02-ui §2.3.4）。
 * 纯常量与纯函数，不 import React；采样展示也复用同一语义。
 */

export const ATTRIBUTION_ERROR_CATEGORIES = [
  'none',
  'client_abort',
  'stream_mid_error',
  'upstream_rate_limited',
  'upstream_auth',
  'upstream_rejected',
  'upstream_unavailable',
  'upstream_timeout',
  'upstream_network',
  'upstream_blocked',
  'gateway_quota',
  'gateway_budget',
  'gateway_invalid',
  'gateway_unavailable',
  'gateway_internal',
] as const;

export type AttributionErrorCategory = (typeof ATTRIBUTION_ERROR_CATEGORIES)[number];

export const ATTRIBUTION_ERROR_LABELS: Record<AttributionErrorCategory, string> = {
  none: '无错误',
  client_abort: '客户端中断',
  stream_mid_error: '流式中途错误',
  upstream_rate_limited: '上游限流（429）',
  upstream_auth: '上游鉴权失败（401/403）',
  upstream_rejected: '上游拒绝请求（4xx）',
  upstream_unavailable: '上游不可用（5xx）',
  upstream_timeout: '上游超时',
  upstream_network: '上游网络错误',
  upstream_blocked: '上游拦截',
  gateway_quota: '网关配额超限',
  gateway_budget: '网关预算超限',
  gateway_invalid: '请求校验失败',
  gateway_unavailable: '无可用上游',
  gateway_internal: '网关内部错误',
};

const ERROR_CATEGORY_SET = new Set<string>(ATTRIBUTION_ERROR_CATEGORIES);

export function isAttributionErrorCategory(value: string): value is AttributionErrorCategory {
  return ERROR_CATEGORY_SET.has(value);
}

/** 筛选与展示共用；未知/空回退「其他错误」。 */
export function errorCategoryLabel(value: string): string {
  if (!value) return '其他错误';
  return ATTRIBUTION_ERROR_LABELS[value as AttributionErrorCategory] || '其他错误';
}

/** 尝试明细里 none 展示为「无」。 */
export function attemptErrorCategoryLabel(value: string): string {
  if (!value || value === 'none') return '无';
  return errorCategoryLabel(value);
}

export const ATTRIBUTION_ERROR_FILTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'all', label: '全部错误类别' },
  ...ATTRIBUTION_ERROR_CATEGORIES.map((value) => ({
    value,
    label: ATTRIBUTION_ERROR_LABELS[value],
  })),
];

export const ATTRIBUTION_SKIP_REASONS = [
  'no_endpoint',
  'no_key',
  'cooldown',
  'invalid_config',
  'client_abort',
  'budget',
  'quota',
  'other',
] as const;

export type AttributionSkipReason = (typeof ATTRIBUTION_SKIP_REASONS)[number];

export const ATTRIBUTION_SKIP_REASON_LABELS: Record<string, string> = {
  no_endpoint: '无兼容端点',
  no_key: '无可用密钥',
  cooldown: '冷却中',
  invalid_config: '配置无效',
  client_abort: '客户端断开',
  budget: '预算拒绝',
  quota: '配额拒绝',
  other: '其他原因',
};

export function skipReasonLabel(value: string): string {
  return ATTRIBUTION_SKIP_REASON_LABELS[value] || '其他原因';
}

export const ATTRIBUTION_MODE_LABELS: Record<string, string> = {
  primary_backup: '主备',
  regular: '常规',
};

export function attributionModeLabel(value: string): string {
  return ATTRIBUTION_MODE_LABELS[value] || value || '—';
}

export const ATTRIBUTION_RESULT_LABELS: Record<string, string> = {
  success: '成功',
  failed: '失败',
  interrupted: '中断',
};

export function attributionResultLabel(value: string): string {
  return ATTRIBUTION_RESULT_LABELS[value] || value || '—';
}

export function attributionResultTone(value: string): 'success' | 'danger' | 'warn' | 'neutral' {
  if (value === 'success') return 'success';
  if (value === 'failed') return 'danger';
  if (value === 'interrupted') return 'warn';
  return 'neutral';
}

export const ATTRIBUTION_PROTOCOL_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
};

export function attributionProtocolLabel(value: string): string {
  const raw = value.trim();
  if (!raw) return '—';
  return ATTRIBUTION_PROTOCOL_LABELS[raw] || raw;
}

export const ATTRIBUTION_ENDPOINT_LABELS: Record<string, string> = {
  messages: 'Messages',
  chat: 'Chat Completions',
  responses: 'Responses',
  embeddings: 'Embeddings',
  rerank: 'Rerank',
  moderation: 'Moderation',
  tts: '语音合成',
  asr: '语音转写',
  image: '图片生成',
  video: '视频生成',
  count_tokens: 'Token 计数',
};

export function attributionEndpointLabel(value: string): string {
  const raw = value.trim();
  if (!raw) return '—';
  return ATTRIBUTION_ENDPOINT_LABELS[raw] || raw;
}

export const ATTRIBUTION_RESPONSE_TYPE_LABELS: Record<string, string> = {
  json: 'JSON',
  sse: 'SSE',
  binary: '二进制',
};

export function attributionResponseTypeLabel(value: string | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '—';
  return ATTRIBUTION_RESPONSE_TYPE_LABELS[raw] || raw;
}

/** 采样旧类别映射到统一错误类别展示语义（不改采样枚举与表字段）。 */
export function samplingErrorDisplayLabel(value: string): string {
  if (value === 'upstream_auth_address') return ATTRIBUTION_ERROR_LABELS.upstream_auth;
  if (!value) return '其他错误';
  return ATTRIBUTION_ERROR_LABELS[value as AttributionErrorCategory] || '其他错误';
}
