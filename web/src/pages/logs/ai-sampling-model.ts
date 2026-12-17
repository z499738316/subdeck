/*
 * AI 采样纯模型：枚举中文、默认值、表单校验、URL 参数与筛选条件。
 * 不 import React；便于单测。
 */
import { samplingErrorDisplayLabel } from './attribution-labels';

export { samplingErrorDisplayLabel };
export interface SamplingConfig {
  enabled: boolean;
  ratioPercent: number;
  maxPerHour: number;
  retentionHours: number;
  maxTotal: number;
}

export const SAMPLING_DEFAULTS: SamplingConfig = {
  enabled: false,
  ratioPercent: 10,
  maxPerHour: 100,
  retentionHours: 24,
  maxTotal: 20_000,
};

export const SAMPLING_RANGES = ['1h', '6h', '24h', '72h', 'all'] as const;
export type SamplingRange = (typeof SAMPLING_RANGES)[number];

export const SAMPLING_RANGE_LABELS: Record<SamplingRange, string> = {
  '1h': '1 小时',
  '6h': '6 小时',
  '24h': '24 小时',
  '72h': '72 小时',
  all: '全部保留',
};

export const SAMPLING_RANGE_HOURS: Record<SamplingRange, number | null> = {
  '1h': 1,
  '6h': 6,
  '24h': 24,
  '72h': 72,
  all: null,
};

export const SAMPLING_RESULTS = ['all', 'success', 'failed', 'aborted'] as const;
export type SamplingResult = (typeof SAMPLING_RESULTS)[number];

export const SAMPLING_RESULT_LABELS: Record<SamplingResult, string> = {
  all: '全部结果',
  success: '成功',
  failed: '失败',
  aborted: '中断',
};

export const SAMPLING_ERROR_CATEGORIES = [
  'stream_mid_error',
  'upstream_rate_limited',
  'upstream_rejected',
  'upstream_auth_address',
  'upstream_unavailable',
  'gateway_internal',
  'client_abort',
] as const;
export type SamplingErrorCategory = (typeof SAMPLING_ERROR_CATEGORIES)[number];

export const SAMPLING_ERROR_LABELS: Record<string, string> = {
  stream_mid_error: '流式中途错误',
  upstream_rate_limited: '上游限流',
  upstream_rejected: '上游拒绝请求',
  upstream_auth_address: '上游认证或地址错误',
  upstream_unavailable: '上游不可用或超时',
  gateway_internal: '网关内部或配置错误',
  client_abort: '客户端中断',
};

export const STOP_REASON_LABELS: Record<string, string> = {
  end_turn: '正常结束',
  max_tokens: '达到 max_tokens',
  stop_sequence: '命中停止词',
  tool_use: '调用工具',
  stop: '正常结束',
  length: '达到长度上限',
  content_filter: '内容过滤',
  other: '其他',
};

export const ABORT_STAGE_LABELS: Record<string, string> = {
  pre_upstream: '请求上游前',
  awaiting_upstream_headers: '等待上游响应头',
  upstream_responded: '上游已响应',
  streaming: '流式传输中',
  writing_response: '写回响应中',
  unknown: '未知',
};

export const PROTOCOL_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
};

export const RESPONSE_TYPE_LABELS: Record<string, string> = {
  json: 'JSON',
  sse: 'SSE',
  binary: '二进制',
};

export function responseTypeLabel(value: string | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '—';
  return RESPONSE_TYPE_LABELS[raw] || raw;
}

export const ENDPOINT_LABELS: Record<string, string> = {
  messages: 'Messages',
  chat: 'Chat Completions',
  responses: 'Responses',
  embeddings: 'Embeddings',
  rerank: 'Rerank',
  tts: '语音合成',
  asr: '语音识别',
  image: '图片生成',
  video: '视频',
  moderation: '内容审核',
};

export const USAGE_SOURCE_LABELS: Record<string, string> = {
  upstream: '上游返回',
  estimated: '上游未报告，本地估算',
};

export function errorCategoryLabel(value: string): string {
  return SAMPLING_ERROR_LABELS[value] || '';
}

export function abortStageLabel(value: string): string {
  return ABORT_STAGE_LABELS[value] || '';
}

export function stopReasonLabel(value: string): string {
  if (!value) return '';
  const label = STOP_REASON_LABELS[value];
  return label ? `${label} · ${value}` : value;
}

export function resultOf(sample: { clientStatus: number }): SamplingResult {
  if (sample.clientStatus === 499) return 'aborted';
  return sample.clientStatus >= 200 && sample.clientStatus < 400 ? 'success' : 'failed';
}

export interface SamplingFormValues {
  ratioPercent: string;
  maxPerHour: string;
  retentionHours: string;
}

export type SamplingField = keyof SamplingFormValues;

export function parseInteger(value: string): number | null {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

export function validateSamplingField(field: SamplingField, value: string): string | null {
  const number = parseInteger(value);
  if (number === null) return '请输入整数';
  if (field === 'ratioPercent') {
    if (number === 0) return '比例最小 1%；关闭采样请使用开关';
    if (number > 100) return '采样比例需为 1–100 的整数';
    return null;
  }
  if (field === 'maxPerHour') {
    return number >= 1 && number <= 1000 ? null : '每小时上限需为 1–1000 的整数';
  }
  return number >= 1 && number <= 72 ? null : '保留期需为 1–72 小时的整数';
}

/** 数值表单 → 待提交配置；任一非法返回 null（由字段错误阻断保存）。 */
export function toSamplingUpdate(
  enabled: boolean,
  form: SamplingFormValues,
): { enabled: boolean; ratioPercent: number; maxPerHour: number; retentionHours: number } | null {
  const ratioPercent = parseInteger(form.ratioPercent);
  const maxPerHour = parseInteger(form.maxPerHour);
  const retentionHours = parseInteger(form.retentionHours);
  if (
    ratioPercent === null ||
    maxPerHour === null ||
    retentionHours === null ||
    validateSamplingField('ratioPercent', form.ratioPercent) ||
    validateSamplingField('maxPerHour', form.maxPerHour) ||
    validateSamplingField('retentionHours', form.retentionHours)
  ) {
    return null;
  }
  return { enabled, ratioPercent, maxPerHour, retentionHours };
}

export function formOf(config: SamplingConfig): SamplingFormValues {
  return {
    ratioPercent: String(config.ratioPercent),
    maxPerHour: String(config.maxPerHour),
    retentionHours: String(config.retentionHours),
  };
}

export function formDirty(config: SamplingConfig, form: SamplingFormValues): boolean {
  return (
    form.ratioPercent !== String(config.ratioPercent) ||
    form.maxPerHour !== String(config.maxPerHour) ||
    form.retentionHours !== String(config.retentionHours)
  );
}

/** 范围大于当前保留期（或「全部保留」）时的提示。 */
export function retentionHint(range: SamplingRange, retentionHours: number): string {
  if (range === 'all') return '「全部保留」指保留期内的全部样本。';
  const hours = SAMPLING_RANGE_HOURS[range];
  if (hours !== null && hours > retentionHours) {
    return `保留期 ${retentionHours} 小时；该范围只含仍在保留期内的样本。`;
  }
  return '';
}

/** 采样列表空态文案：无匹配 / 开启无记录 / 关闭保留期内无历史。 */
export function samplingEmptyText({
  enabled,
  retainedTotal,
  filteredTotal,
}: {
  enabled: boolean;
  retainedTotal: number;
  filteredTotal: number;
}): string {
  if (filteredTotal > 0) return '';
  if (retainedTotal > 0) return '没有匹配的采样记录，调整时间范围或筛选条件。';
  return enabled ? '还没有采样记录，等下一次 AI 请求后再看。' : '保留期内还没有历史样本。';
}

export function formatMs(value: number): string {
  return value > 0 ? `${value} ms` : '—';
}
