/*
 * AI 用量 ·「按访问密钥」表格的纯模型与文案：解析后的行类型、状态/费用标签、
 * 单位用量拼接、归属对账（meta 缺失用当前行兜底）、聚合筛选选项与查询参数。
 */
import { formatNumber } from '@/lib/format';
import type { AiUsageExportQuery, AiUsageKeysQuery } from '@/lib/contracts/generated';
import type { AiAggregate } from './traffic-model';

export const KEY_USAGE_PAGE_SIZE = 20;

export interface AiKeyUsageRow {
  rowKey: string;
  aggregateId: number | null;
  aggregateName: string;
  keyId: number | null;
  keyName: string;
  keyMask: string;
  keyStatus: string;
  requests: number;
  billableRequests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  characters: number;
  audioSeconds: number;
  images: number;
  videoSeconds: number;
  estimatedRequests: number;
  cost: number | null;
  costUnknown: number;
  costStatus: string;
}

export interface AiKeyUsageMeta {
  range: string;
  since: string;
  totalRequests: number | null;
  attributedRequests: number | null;
  unattributedRequests: number | null;
}

export interface AiKeyUsageData {
  items: AiKeyUsageRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  meta: AiKeyUsageMeta;
}

export type KeyUsageTone = 'success' | 'neutral' | 'info' | 'warn' | 'danger';

export const KEY_STATUS_LABELS: Record<string, string> = {
  enabled: '启用',
  disabled: '停用',
  deleted: '已删除', // 01 冻结的密钥状态文案例外
  unattributed: '未归属',
};

export const KEY_STATUS_TONES: Record<string, KeyUsageTone> = {
  enabled: 'success',
  disabled: 'neutral',
  deleted: 'neutral',
  unattributed: 'info',
};

export const KEY_COST_STATUS: Record<
  string,
  { label: string; tone: 'success' | 'warn' | 'neutral' }
> = {
  known: { label: '金额完整', tone: 'success' },
  partial: { label: '部分估算', tone: 'warn' },
  unknown: { label: '费用未知', tone: 'warn' },
  none: { label: '未计费', tone: 'neutral' },
};

export interface KeyUsageIdentity {
  name: string;
  status: string;
  tone: KeyUsageTone;
  mask: string;
  idText: string;
}

/** 未归属行固定名称/状态/掩码；其余空名称「未命名密钥」、缺失掩码「—」。 */
export function keyUsageIdentity(row: AiKeyUsageRow): KeyUsageIdentity {
  if (row.keyStatus === 'unattributed') {
    return { name: '未归属（历史）', status: '未归属', tone: 'info', mask: '—', idText: '' };
  }
  return {
    name: row.keyName || '未命名密钥',
    status: KEY_STATUS_LABELS[row.keyStatus] || '—',
    tone: KEY_STATUS_TONES[row.keyStatus] || 'neutral',
    mask: row.keyMask || '—',
    idText: row.keyId && row.keyId > 0 ? `#${row.keyId}` : '',
  };
}

/** 单位用量仅列非 0 项；全 0 返回空数组（由单元格显示 —）。 */
export function keyUsageUnitParts(row: AiKeyUsageRow): string[] {
  const parts: string[] = [];
  if (row.characters > 0) parts.push(`字符 ${formatNumber(row.characters)}`);
  if (row.audioSeconds > 0) parts.push(`音频 ${formatNumber(row.audioSeconds)} 秒`);
  if (row.images > 0) parts.push(`图片 ${formatNumber(row.images)}`);
  if (row.videoSeconds > 0) parts.push(`视频 ${formatNumber(row.videoSeconds)} 秒`);
  if (row.estimatedRequests > 0) parts.push(`估算 ${formatNumber(row.estimatedRequests)} 次`);
  return parts;
}

export interface KeyUsageTotals {
  attributed: number | null;
  unattributed: number | null;
  total: number | null;
}

function derivedTotals(items: readonly AiKeyUsageRow[]): KeyUsageTotals {
  if (!items.length) return { attributed: null, unattributed: null, total: null };
  let attributed = 0;
  let unattributed = 0;
  for (const item of items) {
    if (item.keyStatus === 'unattributed') unattributed += item.requests;
    else attributed += item.requests;
  }
  return { attributed, unattributed, total: attributed + unattributed };
}

/** 优先响应 meta；缺失字段用当前行合计兜底，无行时保留 null（显示 —）。 */
export function keyUsageTotals(data: AiKeyUsageData | undefined): KeyUsageTotals {
  if (!data) return { attributed: null, unattributed: null, total: null };
  const rows = derivedTotals(data.items);
  return {
    attributed: data.meta.attributedRequests ?? rows.attributed,
    unattributed: data.meta.unattributedRequests ?? rows.unattributed,
    total: data.meta.totalRequests ?? rows.total,
  };
}

function countText(value: number | null): string {
  return value === null ? '—' : formatNumber(value);
}

export function keyUsageMetaText(
  data: AiKeyUsageData | undefined,
  loading: boolean,
  error: boolean,
): string {
  if (loading) return '正在读取密钥用量';
  if (error) return '读取失败';
  if (!data) return '正在读取密钥用量';
  const totals = keyUsageTotals(data);
  const base = `归属 ${countText(totals.attributed)} 次 · 未归属 ${countText(totals.unattributed)} 次 · 合计 ${countText(totals.total)} 次`;
  return data.total === 0 ? `${base} · 当前筛选没有可导出的数据` : base;
}

export function buildKeyUsageQuery(
  range: '24h' | '7d' | '30d',
  aggregateId: number | null,
  page: number,
): AiUsageKeysQuery {
  return {
    range,
    ...(aggregateId !== null ? { aggregateId } : {}),
    page,
    pageSize: KEY_USAGE_PAGE_SIZE,
  };
}

export function keyUsageExportQuery(
  range: '24h' | '7d' | '30d',
  aggregateId: number | null,
): AiUsageExportQuery {
  return { section: 'keys', range, ...(aggregateId !== null ? { aggregateId } : {}) };
}

export interface KeyAggregateOption {
  id: number;
  name: string;
  label: string;
  title: string;
}

function addAggregateName(names: Map<number, string>, id: number | null, name: string): void {
  if (id === null || !Number.isSafeInteger(id) || id < 1) return;
  const current = names.get(id);
  if (current === undefined || (!current && name)) names.set(id, name);
}

/** 聚合筛选项：优先流量统计聚合，缺失时合并当前行聚合去重；长名称由调用方截断 + title。 */
export function keyAggregateOptions(
  trafficAggregates: readonly Pick<AiAggregate, 'aggregateId' | 'aggregate'>[],
  rows: readonly AiKeyUsageRow[],
  selectedId: number | null,
): KeyAggregateOption[] {
  const names = new Map<number, string>();
  for (const item of trafficAggregates) addAggregateName(names, item.aggregateId, item.aggregate);
  for (const row of rows) addAggregateName(names, row.aggregateId, row.aggregateName);
  if (selectedId !== null && !names.has(selectedId)) names.set(selectedId, '');
  return [...names.entries()].map(([id, name]) => {
    const label = name ? `${name} (#${id})` : `#${id}`;
    return { id, name: name || `#${id}`, label, title: label };
  });
}
