/*
 * 内容质量纯函数（4.9.0）：格式化、分布排序、趋势标签与状态判定。
 * 不 import React；只消费详情契约里的计数/时间/固定类别，不读取任何节点级字段。
 */
import type { AggregateView } from '@/lib/contracts/generated';
import { formatDateTime, formatNumber } from '@/lib/format';

type Quality = NonNullable<AggregateView['quality']>;
export type QualityLatest = NonNullable<Quality['latest']>;
export type QualityFormatView = NonNullable<Quality['formats']>[number];
export type QualityPoint = NonNullable<QualityFormatView['latest']>;
export type QualityFailure = NonNullable<QualityFormatView['failure']>;
export type QualityChange = NonNullable<QualityFormatView['change']>;
export type QualityTrendPoint = QualityFormatView['trend'][number];

export type QualityState = 'loading' | 'error' | 'empty' | 'pending' | 'unsupported' | 'ready';

export interface DistributionItem {
  name: string;
  count: number;
}

export interface DeltaItem {
  name: string;
  count: number;
  /** 带符号的计数文本，负数使用 U+2212。 */
  text: string;
}

const MINUS = '−';
const TEN_MINUTES = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const TRAILING_NAMES = new Set(['其他', '未知']);
const FORMAT_LABELS: Record<string, string> = { mihomo: 'mihomo', singbox: 'sing-box' };
const FAILURE_LABELS: Record<string, string> = {
  parse_failed: '解析失败',
  too_large: '内容过大',
  timeout: '解析超时',
  internal_error: '统计暂不可用',
};
const SUPPORTED_FORMATS = new Set(['mihomo', 'singbox']);

export function isSupportedFormat(formatId: string | null | undefined): boolean {
  return SUPPORTED_FORMATS.has(String(formatId ?? ''));
}

export function formatLabel(format: string | null | undefined): string {
  return FORMAT_LABELS[String(format ?? '')] ?? String(format ?? '');
}

export function failureLabel(category: string | null | undefined): string {
  return FAILURE_LABELS[String(category ?? '')] ?? '统计暂不可用';
}

/** 失败时间的完整展示；空值显示破折号。 */
export function failureAtLabel(at: string | null | undefined): string {
  return at ? formatDateTime(at) : '—';
}

function finite(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function signedText(value: number): string {
  const sign = value > 0 ? '+' : value < 0 ? MINUS : '';
  return `${sign}${formatNumber(Math.abs(value))}`;
}

/** 变化文案：首次 / 无变化 / 较上次 ±n（±x%）；上一点为 0 时不显示百分比。 */
export function changeText(change: QualityChange | null | undefined): string {
  if (!change) return '';
  if (change.kind === 'first') return '首次统计';
  if (change.kind === 'same') return '较上次无变化';
  const delta = finite(change.totalDelta) ?? 0;
  const percent = finite(change.percent);
  const base = `较上次 ${signedText(delta)}`;
  if (percent === null) return base;
  return `${base}（${signedText(Math.round(percent))}%）`;
}

/** 变化 title：上次 N → 当前 M；首次/无变化返回 null。 */
export function changeTitle(
  change: QualityChange | null | undefined,
  currentNodeCount: number,
): string | null {
  if (!change || change.kind !== 'changed') return null;
  const previous = finite(change.previousCount);
  if (previous === null) return null;
  return `上次 ${formatNumber(previous)} → 当前 ${formatNumber(currentNodeCount)}`;
}

/** 协议/地区分项差：只保留非零项，按绝对差降序、同值按名称。 */
export function deltaItems(delta: unknown): DeltaItem[] {
  if (!delta || typeof delta !== 'object' || Array.isArray(delta)) return [];
  const items: DeltaItem[] = [];
  for (const [name, raw] of Object.entries(delta as Record<string, unknown>)) {
    const count = finite(raw);
    if (count === null || count === 0) continue;
    items.push({ name, count, text: signedText(count) });
  }
  return items.sort(
    (left, right) =>
      Math.abs(right.count) - Math.abs(left.count) || left.name.localeCompare(right.name),
  );
}

/** 分布计数：正计数降序，同数按名称，「其他」「未知」固定最后。 */
export function sortDistribution(counts: unknown): DistributionItem[] {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return [];
  const items: DistributionItem[] = [];
  for (const [name, raw] of Object.entries(counts as Record<string, unknown>)) {
    const count = finite(raw);
    if (count === null || count <= 0) continue;
    items.push({ name, count });
  }
  return items.sort((left, right) => {
    const trailing = Number(TRAILING_NAMES.has(left.name)) - Number(TRAILING_NAMES.has(right.name));
    if (trailing !== 0) return trailing;
    if (right.count !== left.count) return right.count - left.count;
    return left.name.localeCompare(right.name);
  });
}

export function distributionTotal(counts: unknown): number {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return 0;
  let total = 0;
  for (const raw of Object.values(counts as Record<string, unknown>)) {
    const count = finite(raw);
    if (count !== null && count > 0) total += count;
  }
  return total;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function trendLabel(at: string, span: number): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  const hour = pad2(date.getHours());
  const minute = pad2(date.getMinutes());
  if (span < TEN_MINUTES) return `${hour}:${minute}:${pad2(date.getSeconds())}`;
  if (span < DAY) return `${hour}:${minute}`;
  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  if (span <= WEEK) return `${monthDay} ${hour}:${minute}`;
  return monthDay;
}

/** 趋势 x 轴标签：跨度 <10 分钟到秒、<24h 到分、≤7 天带日期、>7 天只留月日。 */
export function trendLabels(trend: ReadonlyArray<QualityTrendPoint>): string[] {
  if (trend.length === 0) return [];
  const first = Date.parse(trend[0].at);
  const last = Date.parse(trend[trend.length - 1].at);
  const span = Number.isFinite(first) && Number.isFinite(last) ? last - first : 0;
  return trend.map((point) => trendLabel(point.at, span));
}

/** 图表行：x 轴为时间标签，序列为节点数。 */
export function trendRows(trend: ReadonlyArray<QualityTrendPoint>): Array<Record<string, unknown>> {
  const labels = trendLabels(trend);
  return trend.map((point, index) => ({
    时间: labels[index],
    节点数: finite(point.nodeCount) ?? 0,
  }));
}

function trendCounts(trend: ReadonlyArray<QualityTrendPoint>): number[] {
  return trend.map((point) => finite(point.nodeCount) ?? 0);
}

/** 可见摘要：当前序列 n 个统计点 · 最高 h · 最低 l · 最新 c。 */
export function trendSummaryText(trend: ReadonlyArray<QualityTrendPoint>): string {
  const counts = trendCounts(trend);
  if (counts.length === 0) return '';
  const latest = counts[counts.length - 1];
  return `当前序列 ${counts.length} 个统计点 · 最高 ${formatNumber(Math.max(...counts))} · 最低 ${formatNumber(
    Math.min(...counts),
  )} · 最新 ${formatNumber(latest)}`;
}

/** 图表替代文本：点数、首末值、最高最低。 */
export function trendAriaLabel(trend: ReadonlyArray<QualityTrendPoint>): string {
  const counts = trendCounts(trend);
  if (counts.length === 0) return '';
  return `节点数趋势：当前序列 ${counts.length} 个统计点，从 ${formatNumber(
    counts[0],
  )} 到 ${formatNumber(counts[counts.length - 1])}，最高 ${formatNumber(
    Math.max(...counts),
  )}，最低 ${formatNumber(Math.min(...counts))}。`;
}

/** 失败是否晚于最近一次成功统计（只有更晚的失败才提示「最近统计失败」）。 */
export function failureIsNewer(
  failure: QualityFailure | null | undefined,
  statsAt: string | null | undefined,
): boolean {
  if (!failure) return false;
  return String(failure.at || '') > String(statsAt || '');
}

function statsAtValue(view: QualityFormatView): number {
  const time = Date.parse(view.latest?.statsAt ?? '');
  return Number.isFinite(time) ? time : 0;
}

/** 默认格式：最近一次成功统计；同一时刻 mihomo 优先。 */
export function defaultQualityFormat(formats: QualityFormatView[]): QualityFormatView | null {
  let best: QualityFormatView | null = null;
  for (const view of formats) {
    if (!view.latest) continue;
    if (!best) {
      best = view;
      continue;
    }
    const diff = statsAtValue(view) - statsAtValue(best);
    if (diff > 0 || (diff === 0 && view.format === 'mihomo')) best = view;
  }
  return best;
}

/** 无成功统计时，用最近一次失败解释「失败且无历史」。 */
export function failureQualityFormat(formats: QualityFormatView[]): QualityFormatView | null {
  let best: QualityFormatView | null = null;
  for (const view of formats) {
    if (!view.failure) continue;
    const currentAt = String(view.failure.at || '');
    const bestAt = String(best?.failure?.at || '');
    if (!best || currentAt > bestAt) best = view;
  }
  return best;
}

/** 内容质量状态判定；失败无历史由调用方优先渲染失败说明。 */
export function qualityState(input: {
  isPending: boolean;
  isError: boolean;
  hasData: boolean;
  latest: unknown | null | undefined;
  contentCache: ReadonlyArray<{ formatId?: string | null }> | null | undefined;
}): QualityState {
  if (input.isPending) return 'loading';
  if (input.isError && !input.hasData) return 'error';
  if (input.latest) return 'ready';
  const entries = input.contentCache ?? [];
  if (entries.some((entry) => isSupportedFormat(entry.formatId))) return 'pending';
  return entries.length > 0 ? 'unsupported' : 'empty';
}
