/*
 * 统计结果写入与骤降通知（4.9.0）：同摘要只更新时间、变化才追加、30 点上限。
 * 写库/通知失败只记类别，不影响公开响应；通知冷却按聚合持久化，不依赖通用去重。
 */
import { readNodeDropConfig } from '../../../../shared/aggregate-node-drop.js';
import { shouldDrop } from './decision.js';
import { buildNodeDropPayload } from './payload.js';
import { sameSummary } from './summarize.js';
import type { NodeSummaryLike } from './summarize.js';
import type {
  NodeStatsFailureInput,
  NodeStatsNotifyInput,
  NodeStatsPoint,
  NodeStatsPointInput,
} from './repository.js';

const COOLDOWN_MS_PER_HOUR = 60 * 60 * 1000;
const FAILURE_CATEGORIES = new Set([
  'parse_failed',
  'too_large',
  'timeout',
  'internal_error',
  'aborted',
]);

interface ErrorLike {
  code?: unknown;
  name?: unknown;
  message?: unknown;
}

interface RecordLogger {
  info?(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

type NodeDropDispatch =
  ((payload: Record<string, unknown>) => { queued?: unknown } | null | undefined) | null;

interface RecordRepository {
  latestForFormat(aggregateId: unknown, format: unknown): NodeStatsPoint | null;
  touchPoint(point: NodeStatsPoint, statsAt: unknown, repeatCount: number): void;
  clearFailure(aggregateId: unknown, format: unknown, at: unknown): void;
  insertPoint(point: NodeStatsPointInput): number;
  prunePoints(aggregateId: unknown, format: unknown): void;
  recordFailure(input: NodeStatsFailureInput): void;
  lastNotifiedAt(aggregateId: unknown): string;
  markNotified(input: NodeStatsNotifyInput): void;
}

interface RecordAggregate {
  id?: number;
  config?: unknown;
  [key: string]: unknown;
}

interface RecordContext {
  repo: RecordRepository;
  dispatch?: NodeDropDispatch;
  logger: RecordLogger;
  clock: () => number;
}

interface NodeDropConfigLike {
  enabled?: unknown;
  cooldownHours?: unknown;
  [key: string]: unknown;
}

interface NotifyInput {
  aggregate: RecordAggregate;
  formatId: unknown;
  previous: NodeStatsPoint;
  current: NodeStatsPointLike;
  config: NodeDropConfigLike;
}

interface InsertChangedInput {
  aggregate: RecordAggregate;
  formatId: unknown;
  sequence: string;
  summary: NodeSummaryLike;
  partial: unknown;
  at: unknown;
}

interface RecordSuccessInput {
  aggregate: RecordAggregate;
  formatId: unknown;
  sequence: string;
  summary: NodeSummaryLike;
  partial: unknown;
  at: unknown;
}

interface RecordFailureInput {
  aggregate: RecordAggregate;
  formatId: unknown;
  at: unknown;
  error: ErrorLike | null | undefined;
}

interface NodeStatsPointLike {
  nodeCount: number;
  statsAt?: unknown;
  protocolCounts: Record<string, unknown>;
  regionCounts: Record<string, unknown>;
  [key: string]: unknown;
}

function categoryOf(error: ErrorLike | null | undefined): string {
  const code = String(error?.code || '');
  return FAILURE_CATEGORIES.has(code) && code !== 'aborted' ? code : 'internal_error';
}

function summaryOf(summary: NodeSummaryLike, partial: unknown): NodeSummaryLike {
  return { ...summary, partial: Boolean(partial) };
}

function isSamePoint(latest: NodeStatsPoint | null, summary: NodeSummaryLike): boolean {
  return Boolean(latest) && sameSummary(latest, summary);
}

function withinCooldown(
  repo: RecordRepository,
  aggregateId: unknown,
  config: NodeDropConfigLike,
  now: number,
): boolean {
  const last = Date.parse(repo.lastNotifiedAt(aggregateId) || '');
  if (!Number.isFinite(last)) return false;
  return now - last < Number(config.cooldownHours) * COOLDOWN_MS_PER_HOUR;
}

function notify(
  { repo, dispatch, logger, clock }: RecordContext,
  { aggregate, formatId, previous, current, config }: NotifyInput,
): void {
  if (!config.enabled || typeof dispatch !== 'function') return;
  if (!shouldDrop({ previous, current, config, sameSequence: true })) return;
  try {
    if (withinCooldown(repo, aggregate.id, config, clock())) return;
    const dropped = previous.nodeCount - current.nodeCount;
    const percent = (dropped / previous.nodeCount) * 100;
    const payload = buildNodeDropPayload({
      aggregate,
      formatId,
      previous,
      current,
      percent,
      at: current.statsAt,
    });
    const result = dispatch({ ...payload, minIntervalMinutes: Number(config.cooldownHours) * 60 });
    if (Number(result?.queued) > 0) {
      repo.markNotified({ aggregateId: aggregate.id, format: formatId, at: current.statsAt });
    }
  } catch (error) {
    const caught = error as ErrorLike | null | undefined;
    logger.warn('节点骤降通知失败', {
      aggregateId: aggregate.id,
      format: formatId,
      name: caught?.name,
    });
  }
}

function insertChanged(
  { repo, logger }: RecordContext,
  { aggregate, formatId, sequence, summary, partial, at }: InsertChangedInput,
) {
  repo.insertPoint({
    aggregateId: aggregate.id,
    format: formatId,
    memberSequence: sequence,
    statsAt: at,
    ...summary,
    partial,
    unchanged: false,
    repeatCount: 0,
  });
  repo.prunePoints(aggregate.id, formatId);
  logger.info?.('节点统计已更新', {
    aggregateId: aggregate.id,
    format: formatId,
    nodeCount: summary.nodeCount,
  });
  return { id: 0, statsAt: at, ...summary, partial, memberSequence: sequence, unchanged: false };
}

/**
 * 记录一次成功解析。返回 { changed, current, previous } 供调用方（测试）断言。
 * 写库失败转成失败状态；失败状态也写不进时只记内部日志。
 */
export function recordSuccess(
  ctx: RecordContext,
  { aggregate, formatId, sequence, summary, partial, at }: RecordSuccessInput,
) {
  const { repo } = ctx;
  const currentSummary = summaryOf(summary, partial);
  try {
    const latest = repo.latestForFormat(aggregate.id, formatId);
    if (latest && latest.memberSequence === sequence && isSamePoint(latest, currentSummary)) {
      repo.touchPoint(latest, at, latest.repeatCount + 1);
      repo.clearFailure(aggregate.id, formatId, at);
      return {
        changed: false,
        current: { ...latest, statsAt: at, unchanged: true },
        previous: latest,
      };
    }
    insertChanged(ctx, { aggregate, formatId, sequence, summary, partial, at });
    repo.clearFailure(aggregate.id, formatId, at);
    const sameSequence = Boolean(latest && latest.memberSequence === sequence);
    const currentPoint: NodeStatsPointLike = {
      ...currentSummary,
      statsAt: at,
      unchanged: false,
      memberSequence: sequence,
    };
    if (sameSequence && latest) {
      notify(ctx, {
        aggregate,
        formatId,
        previous: latest,
        current: currentPoint,
        config: readNodeDropConfig(aggregate.config),
      });
    }
    return { changed: true, current: currentPoint, previous: sameSequence ? latest : null };
  } catch (error) {
    recordFailure(ctx, {
      aggregate,
      formatId,
      at,
      error: error as ErrorLike | null | undefined,
    });
    return { changed: false, current: null, previous: null };
  }
}

/** 记录一次失败尝试；保留上次成功统计，不新增历史点、不通知。 */
export function recordFailure(
  ctx: RecordContext,
  { aggregate, formatId, at, error }: RecordFailureInput,
): void {
  const { repo, logger } = ctx;
  const category = categoryOf(error);
  try {
    repo.recordFailure({ aggregateId: aggregate.id, format: formatId, category, at });
  } catch (writeError) {
    const caught = writeError as ErrorLike | null | undefined;
    logger.warn('节点统计状态写入失败', {
      aggregateId: aggregate.id,
      format: formatId,
      name: caught?.name,
    });
  }
  if (category !== 'internal_error') {
    logger.warn('节点统计失败', { aggregateId: aggregate.id, format: formatId, category });
  }
}
