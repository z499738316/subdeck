/*
 * 统计视图（4.9.0）：列表只带最小摘要，详情带两种格式的最新点、变化、失败与趋势。
 * 只输出计数、时间、格式、序列指纹与固定失败类别；不含节点级字段。
 */
import { readNodeDropConfig } from '../../../../shared/aggregate-node-drop.js';
import { computeChange, shouldDrop } from './decision.js';
import { SUPPORTED_FORMATS } from './parser.js';
import { memberSequence } from './sequence.js';
import type { NodeStatsPoint, NodeStatsPointInput } from './repository.js';

interface QualityViewRepository {
  latestForFormat(aggregateId: unknown, format: string): NodeStatsPoint | null;
  failureOf(aggregateId: unknown, format: string): { category: string; at: string } | null;
  previousPoint(point: NodeStatsPointInput): NodeStatsPoint | null;
  seriesPoints(point: NodeStatsPointInput, retention: unknown): NodeStatsPoint[];
  latestAnyFormat(aggregateId: unknown): NodeStatsPoint | null;
  memberEpoch(aggregateId: unknown, format: string): number;
}

interface QualityViewAggregate {
  id?: number;
  kind?: unknown;
  hidden?: unknown;
  config?: { subscriptions?: unknown } | null;
  [key: string]: unknown;
}

interface QualityViewContext {
  repo: QualityViewRepository;
  retention: unknown;
  isSubscriptionEnabled: ((name: string) => boolean) | null;
}

interface NodeDropConfigLike {
  [key: string]: unknown;
}

function minimal(point: NodeStatsPoint | null) {
  if (!point) return null;
  return {
    format: point.format,
    nodeCount: point.nodeCount,
    statsAt: point.statsAt,
    partial: Boolean(point.partial),
  };
}

function fullPoint(point: NodeStatsPoint | null) {
  if (!point) return null;
  return {
    format: point.format,
    statsAt: point.statsAt,
    nodeCount: point.nodeCount,
    dedupeCount: point.dedupeCount,
    duplicateCount: point.duplicateCount,
    protocolCounts: point.protocolCounts,
    regionCounts: point.regionCounts,
    memberSequence: point.memberSequence,
    partial: Boolean(point.partial),
    repeatCount: point.repeatCount,
  };
}

function failureAfterSuccess(
  failure: { at?: unknown } | null,
  point: NodeStatsPoint | null,
): boolean {
  if (!failure || !point) return false;
  return String(failure.at || '') > String(point.statsAt || '');
}

function formatView(
  ctx: QualityViewContext,
  aggregate: QualityViewAggregate,
  format: string,
  config: NodeDropConfigLike,
) {
  const { repo, retention } = ctx;
  const point = repo.latestForFormat(aggregate.id, format);
  const failure = repo.failureOf(aggregate.id, format);
  if (!point) {
    return {
      format,
      latest: null,
      failure,
      change: null,
      dropped: false,
      seriesChanged: false,
      trend: [],
    };
  }
  const previous = repo.previousPoint(point);
  let currentSequence: string;
  try {
    currentSequence = memberSequence(
      aggregate,
      ctx.isSubscriptionEnabled,
      repo.memberEpoch(aggregate.id, format),
    );
  } catch {
    currentSequence = '';
  }
  const sameSequence = point.memberSequence === currentSequence;
  const dropped =
    !sameSequence || failureAfterSuccess(failure, point)
      ? false
      : shouldDrop({ previous, current: point, config, sameSequence });
  return {
    format,
    latest: fullPoint(point),
    failure,
    change: computeChange(previous, point),
    dropped,
    seriesChanged: Boolean(currentSequence) && !sameSequence,
    trend: repo
      .seriesPoints(point, retention)
      .map((entry) => ({ at: entry.statsAt, nodeCount: entry.nodeCount })),
  };
}

/** 聚合统计视图；detail=false 时只返回最小 latest 摘要（卡片用）。 */
export function qualityView(
  ctx: QualityViewContext,
  aggregate: QualityViewAggregate | null | undefined,
  { detail = false }: { detail?: boolean } = {},
) {
  if (!aggregate || aggregate.kind !== 'substore' || aggregate.hidden) {
    return { latest: null, ...(detail ? { formats: [] } : {}) };
  }
  const latest = ctx.repo.latestAnyFormat(aggregate.id);
  const view: { latest: ReturnType<typeof minimal>; formats?: unknown[] } = {
    latest: minimal(latest),
  };
  if (!detail) return view;
  const config = readNodeDropConfig(aggregate.config);
  view.formats = SUPPORTED_FORMATS.map((format) => formatView(ctx, aggregate, format, config));
  return view;
}
