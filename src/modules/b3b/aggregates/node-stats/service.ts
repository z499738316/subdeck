/*
 * 订阅节点质量统计服务（4.9.0）：异步调度、单飞、30 秒限频、全局并发上限、
 * 5 MiB/5 秒上限、失败类别落库与视图读取。
 * 生产路径零测试分支；parser/clock/schedule 可注入用于测试。
 */
import { moduleLogger } from '../../../../infra/logger.js';
import { readNodeDropConfig } from '../../../../shared/aggregate-node-drop.js';
import { NodeStatsParseError, isSupportedFormat, parseSubscriptionContent } from './parser.js';
import { recordFailure, recordSuccess } from './record.js';
import { createNodeStatsRepository, NODE_STATS_RETENTION } from './repository.js';
import { memberSequence } from './sequence.js';
import { qualityView } from './view.js';
import type { PlatformDatabase } from '../../../../types/db.js';

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const PARSE_TIMEOUT_MS = 5000;
const MIN_INTERVAL_MS = 30 * 1000;
const MAX_CONCURRENCY = 2;
const KEY_LIMIT = 2000;

interface CaughtError {
  code?: unknown;
  name?: unknown;
  message?: unknown;
}

interface NodeStatsLogger {
  info?(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

type NodeDropDispatch =
  ((payload: Record<string, unknown>) => { queued?: unknown } | null | undefined) | null;

interface NodeStatsAggregate {
  id?: number;
  kind?: unknown;
  hidden?: unknown;
  collection?: unknown;
  config?: Record<string, unknown> | null;
  [key: string]: unknown;
}

interface NodeStatsRunInput {
  aggregate: NodeStatsAggregate;
  formatId: unknown;
  body: unknown;
  partial?: unknown;
}

interface ScheduleInput {
  aggregate?: NodeStatsAggregate | null;
  formatId?: unknown;
  body?: unknown;
  partial?: unknown;
}

type NodeStatsRepository = ReturnType<typeof createNodeStatsRepository>;
type ParseSubscriptionContent = typeof parseSubscriptionContent;

interface SchedulerContext {
  clock: () => number;
  minIntervalMs: number;
  keyLimit: number;
  maxConcurrency: number;
  schedule: (task: () => void) => unknown;
  logger: NodeStatsLogger;
  run?: (input: NodeStatsRunInput) => Promise<void> | undefined;
}

interface NodeStatsContext extends SchedulerContext {
  repo: NodeStatsRepository;
  isSubscriptionEnabled: ((name: string) => boolean) | null;
  dispatch: NodeDropDispatch;
  parse: ParseSubscriptionContent;
  maxBytes: number;
  parseTimeoutMs: number;
  retention: number;
  isClosed: () => boolean;
}

export interface NodeStatsServiceApi {
  schedule(input?: ScheduleInput): boolean;
  qualityView(aggregate: NodeStatsAggregate, options: { detail?: boolean }): unknown;
  readConfig(aggregate: NodeStatsAggregate): Record<string, unknown>;
  invalidateMembers(aggregateIds: unknown): void;
  flush(): Promise<void>;
  dispose(): void;
}

interface NodeStatsServiceOptions {
  db?: PlatformDatabase;
  clock?: () => number;
  isSubscriptionEnabled?: ((name: string) => boolean) | null;
  dispatch?: NodeDropDispatch;
  parse?: ParseSubscriptionContent;
  maxBytes?: number;
  parseTimeoutMs?: number;
  minIntervalMs?: number;
  maxConcurrency?: number;
  keyLimit?: number;
  retention?: number;
  schedule?: (task: () => void) => unknown;
  logger?: NodeStatsLogger;
}

function nowIso(clock: () => number): string {
  return new Date(Number(clock())).toISOString();
}

/**
 * 限频表按 TTL 清理已过期项；仍超上限时淘汰最旧项（环形），
 * 不整体 clear，避免短暂绕过 30 秒限频。
 */
function evictRateEntries(
  lastStarted: Map<string, number>,
  now: number,
  minIntervalMs: number,
  keyLimit: number,
): void {
  if (lastStarted.size < keyLimit) return;
  const expiry = now - minIntervalMs;
  for (const [entryKey, startedAt] of lastStarted) {
    if (startedAt > expiry) continue;
    lastStarted.delete(entryKey);
  }
  while (lastStarted.size >= keyLimit) {
    const oldest = lastStarted.keys().next().value;
    if (oldest === undefined) break;
    lastStarted.delete(oldest);
  }
}

function shouldSkipKey(
  state: { closed: boolean; running: number },
  runningKeys: Set<string>,
  lastStarted: Map<string, number>,
  key: string,
  ctx: { maxConcurrency: number; clock: () => number; minIntervalMs: number },
): boolean {
  if (state.closed) return true;
  if (runningKeys.has(key)) return true;
  if (state.running >= ctx.maxConcurrency) return true;
  const last = lastStarted.get(key);
  return last !== undefined && Number(ctx.clock()) - last < ctx.minIntervalMs;
}

function createScheduler(ctx: SchedulerContext) {
  const { clock, minIntervalMs, keyLimit, schedule, logger } = ctx;
  const lastStarted = new Map<string, number>();
  const runningKeys = new Set<string>();
  const pending = new Set<Promise<void>>();
  const state = { running: 0, closed: false };

  function remember(key: string): void {
    const now = Number(clock());
    evictRateEntries(lastStarted, now, minIntervalMs, keyLimit);
    lastStarted.set(key, now);
    runningKeys.add(key);
    state.running += 1;
  }

  function finish(key: string, task: Promise<void>): void {
    runningKeys.delete(key);
    state.running -= 1;
    pending.delete(task);
  }

  function scheduleStats(input: NodeStatsRunInput): boolean {
    const key = `${input.aggregate.id}:${input.formatId}`;
    if (shouldSkipKey(state, runningKeys, lastStarted, key, ctx)) return false;
    remember(key);
    const run = ctx.run;
    if (!run) return false;
    let start: () => void = () => {};
    const task = new Promise<void>((resolve, reject) => {
      start = () => {
        Promise.resolve(run(input)).then(resolve, reject);
      };
    });
    pending.add(task);
    task.finally(() => finish(key, task)).catch(() => {});
    schedule(start);
    return true;
  }

  async function flush(): Promise<void> {
    await Promise.allSettled([...pending]);
  }

  function dispose(): void {
    state.closed = true;
    pending.clear();
    runningKeys.clear();
    lastStarted.clear();
    state.running = 0;
  }

  return { scheduleStats, flush, dispose, isClosed: () => state.closed, logger };
}

function createRunner(ctx: NodeStatsContext) {
  return async function run({
    aggregate,
    formatId,
    body,
    partial = false,
  }: NodeStatsRunInput): Promise<void> {
    const at = nowIso(ctx.clock);
    let sequence: string;
    try {
      sequence = memberSequence(
        aggregate,
        ctx.isSubscriptionEnabled,
        ctx.repo.memberEpoch(aggregate.id, formatId),
      );
    } catch (error) {
      recordFailure(ctx, {
        aggregate,
        formatId,
        at,
        error: error as CaughtError | null | undefined,
      });
      return;
    }
    const recordInput = { aggregate, formatId, sequence, partial, at };
    try {
      const text = String(body ?? '');
      if (Buffer.byteLength(text, 'utf8') > ctx.maxBytes) {
        throw new NodeStatsParseError('内容过大', 'too_large');
      }
      const summary = await ctx.parse(text, {
        format: formatId,
        clock: ctx.clock,
        timeoutMs: ctx.parseTimeoutMs,
        isClosed: ctx.isClosed,
      });
      if (ctx.isClosed()) return;
      recordSuccess(ctx, { ...recordInput, summary });
    } catch (error) {
      const caught = error as CaughtError | null | undefined;
      if (caught?.code === 'aborted') return;
      recordFailure(ctx, { ...recordInput, error: caught });
    }
  };
}

function invalidateMemberEpochs(
  repo: NodeStatsRepository,
  aggregateIds: unknown,
  logger: NodeStatsLogger,
): void {
  try {
    const ids = Array.isArray(aggregateIds) ? aggregateIds : [aggregateIds];
    for (const id of ids) {
      const aggregateId = Number(id);
      if (Number.isFinite(aggregateId) && aggregateId > 0) repo.bumpMemberEpoch(aggregateId);
    }
  } catch (error) {
    const caught = error as CaughtError | null | undefined;
    logger.warn('节点统计成员序列失效失败', { name: caught?.name });
  }
}

export function createNodeStatsService({
  db,
  clock = Date.now,
  isSubscriptionEnabled = null,
  dispatch = null,
  parse = parseSubscriptionContent,
  maxBytes = MAX_BODY_BYTES,
  parseTimeoutMs = PARSE_TIMEOUT_MS,
  minIntervalMs = MIN_INTERVAL_MS,
  maxConcurrency = MAX_CONCURRENCY,
  keyLimit = KEY_LIMIT,
  retention = NODE_STATS_RETENTION,
  schedule = (task: () => void) => setImmediate(task),
  logger = moduleLogger('node-stats'),
}: NodeStatsServiceOptions = {}): NodeStatsServiceApi {
  if (!db) throw new Error('createNodeStatsService 需要 db');
  const ctx: NodeStatsContext = {
    repo: createNodeStatsRepository(db),
    clock,
    isSubscriptionEnabled,
    dispatch,
    parse,
    maxBytes,
    parseTimeoutMs,
    minIntervalMs,
    maxConcurrency,
    keyLimit,
    retention,
    schedule,
    logger,
    isClosed: () => false,
  };
  const scheduler = createScheduler(ctx);
  ctx.isClosed = scheduler.isClosed;
  ctx.run = createRunner(ctx);
  return {
    /** 公开订阅成功生成后调用；不等待、不抛错。只接受 mihomo/singbox。 */
    schedule({ aggregate, formatId, body, partial }: ScheduleInput = {}) {
      try {
        if (!aggregate?.id || !isSupportedFormat(formatId)) return false;
        if (aggregate.kind && aggregate.kind !== 'substore') return false;
        if (aggregate.hidden) return false;
        return scheduler.scheduleStats({ aggregate, formatId, body, partial: Boolean(partial) });
      } catch (error) {
        const caught = error as CaughtError | null | undefined;
        logger.warn('节点统计调度失败', { name: caught?.name });
        return false;
      }
    },
    qualityView: (aggregate, options) => qualityView(ctx, aggregate, options),
    readConfig: (aggregate) => readNodeDropConfig(aggregate?.config),
    /** 删除被引用代理订阅后调用：相关聚合的成员序列换代，旧统计保留并标记成员已变更。 */
    invalidateMembers: (aggregateIds) => invalidateMemberEpochs(ctx.repo, aggregateIds, logger),
    flush: () => scheduler.flush(),
    dispose: () => scheduler.dispose(),
  };
}
