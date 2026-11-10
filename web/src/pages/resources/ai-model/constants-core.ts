import type { AiEndpoint, JsonObject } from '@/lib/api-types';
import { ENDPOINT_TYPES } from './model-catalog';

export const ENDPOINT_MAX = 16;
export const UPSTREAM_KEY_MAX = 10;
export const KEY_MAX_LENGTH = 4096;
export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 500;
export const MODEL_NAME_MAX = 200;
export const BASE_URL_MAX = 2048;
export const ENDPOINT_TYPE_MAX = 64;
export const ENDPOINT_PATH_MAX = 512;
export const EXPRESSION_MAX = 2000;
export const PRICE_MAX = 1_000_000;
export const MULTIPLIER_MAX = 100;
export const UNIT_SIZE_MAX = 1_000_000_000;
export const BUDGET_TOKEN_MAX = 1_000_000_000_000;
export const BUDGET_COST_MAX = 1_000_000_000;

export const SECTION_KEYS = ['model', 'upstream', 'publish', 'billing', 'budget'] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export const SECTION_LABELS: Record<SectionKey, string> = {
  model: '模型与能力',
  upstream: '上游连接',
  publish: '发布',
  billing: '计费',
  budget: '预算与密钥',
};

export function parseTypeConfigText(
  text: string,
): { ok: true; value: JsonObject } | { ok: false; error: string } {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? `JSON 解析失败：${error.message}` : 'JSON 解析失败',
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '类型专属配置必须是 JSON 对象' };
  }
  return { ok: true, value: parsed as JsonObject };
}

export function stringifyTypeConfig(value: JsonObject): string {
  return JSON.stringify(value, null, 2);
}

export function deriveProtocol(endpoints: AiEndpoint[]): 'openai' | 'anthropic' {
  for (const endpoint of endpoints) {
    const type = String(endpoint.type ?? '').toLowerCase();
    const path = String(endpoint.path ?? '').toLowerCase();
    if (type.includes('anthropic') || type.includes('claude') || path.endsWith('/messages')) {
      return 'anthropic';
    }
  }
  return 'openai';
}

export function endpointSemantic(endpoint: AiEndpoint): string | null {
  const type = String(endpoint.type ?? '').trim();
  const builtin = (ENDPOINT_TYPES as readonly { value: string }[]).find(
    (item) => item.value === type.toLowerCase(),
  );
  if (builtin) return builtin.value;
  const path = String(endpoint.path ?? '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  const byPath: [string, string][] = [
    ['/responses/compact', 'openai-response-compact'],
    ['/responses', 'openai-response'],
    ['/chat/completions', 'openai'],
    ['/messages', 'anthropic'],
    ['/embeddings', 'embeddings'],
    ['/rerank', 'jina-rerank'],
    ['/audio/speech', 'audio-speech'],
    ['/audio/transcriptions', 'audio-transcription'],
    ['/images/generations', 'image-generation'],
    ['/videos', 'openai-video'],
    ['/moderations', 'moderation'],
  ];
  const normalized = `/${path}`;
  for (const [suffix, semantic] of byPath) {
    if (normalized.endsWith(suffix)) return semantic;
  }
  const lower = type.toLowerCase();
  if (type === 'volc-tts') return null;
  if (lower.includes('compact')) return 'openai-response-compact';
  if (lower.includes('response')) return 'openai-response';
  if (lower.includes('anthropic') || lower.includes('claude') || lower.includes('messages')) {
    return 'anthropic';
  }
  if (lower.includes('moderation')) return 'moderation';
  if (lower.includes('rerank')) return 'jina-rerank';
  if (lower.includes('embed')) return 'embeddings';
  if (lower.includes('transcri') || lower.includes('whisper') || lower.includes('asr')) {
    return 'audio-transcription';
  }
  if (lower.includes('speech') || lower.includes('tts')) return 'audio-speech';
  if (lower.includes('image')) return 'image-generation';
  if (lower.includes('video') || lower.includes('sora') || lower.includes('veo')) {
    return 'openai-video';
  }
  if (lower.includes('openai') || lower.includes('chat') || lower.includes('completion')) {
    return 'openai';
  }
  return null;
}

export function buildTimePresets(now = new Date()): { label: string; value: string }[] {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const pad = (value: number) => String(value).padStart(2, '0');
  const dateText = `${year}-${pad(month)}-${pad(day)}`;
  const nowText = `${dateText}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
  const weekday = shifted.getUTCDay();
  const daysToMonday = weekday === 0 ? 1 : weekday === 6 ? 2 : 0;
  const monday = new Date(shifted.getTime() + daysToMonday * 86400000);
  const saturday = new Date(shifted.getTime() + ((6 - weekday + 7) % 7 || 7) * 86400000);
  const monthEnd = new Date(Date.UTC(year, month, 0));
  const dayText = (date: Date) =>
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  return [
    { label: '现在', value: nowText },
    { label: '工作日 09:00', value: `${dayText(monday)}T09:00` },
    { label: '工作日 22:00', value: `${dayText(monday)}T22:00` },
    { label: '周末 12:00', value: `${dayText(saturday)}T12:00` },
    { label: '国庆 10:00', value: `${year}-10-01T10:00` },
    { label: '月末 23:59', value: `${dayText(monthEnd)}T23:59` },
  ];
}

export function formatPrice(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '¥0';
  if (Math.abs(value) < 0.01) return `¥${value.toFixed(4)}`;
  return `¥${value.toFixed(2)}`;
}
