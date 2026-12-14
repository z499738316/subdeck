import type { AiEndpoint } from '@/lib/ai-endpoints';
import { AI_MODEL_TYPES, normalizeModelType } from '@/lib/ai-models';
import { endpointSemanticOf } from '@/lib/ai-endpoints';

export const ENDPOINT_MAX = 16;
export const UPSTREAM_KEY_MAX = 10;
export const KEY_MAX_LENGTH = 4096;
export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 500;
export const MODEL_NAME_MAX = 200;
export const BASE_URL_MAX = 2048;
export const ENDPOINT_TYPE_MAX = 64;
export const ENDPOINT_NAME_MAX = 200;
export const ENDPOINT_PATH_MAX = 512;
export const EXPRESSION_MAX = 2000;
export const PRICE_MAX = 1_000_000;
export const MULTIPLIER_MAX = 100;
export const UNIT_SIZE_MAX = 1_000_000_000;
export const BUDGET_TOKEN_MAX = 1_000_000_000_000;
export const BUDGET_COST_MAX = 1_000_000_000;

/** 编辑器四 Tab（与 ui-cluster 的 CLUSTER_TABS 一致）。 */
export const SECTION_KEYS = ['basic', 'models', 'mappings'] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export const SECTION_LABELS: Record<SectionKey, string> = {
  basic: '基础信息',
  models: '模型',
  mappings: '模型映射',
};

/** 测试 payload 的对话协议：端点含 anthropic/messages 用 anthropic，否则 openai。 */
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

/** 端点语义唯一实现来自 lib/ai-endpoints；本文件只做页面层再导出。 */
export const endpointSemantic = endpointSemanticOf;

export { AI_MODEL_TYPES, normalizeModelType };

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
