/*
 * B6a 通知投递队列：固定并发 4、等待队列上限 100、可重试错误最多 3 次尝试（timing 延迟）、
 * 关闭预算内等待在途并在超时后中止写 skipped。只做队列/重试/结算，不碰数据库与渠道读取。
 */
export const NOTIFY_CONCURRENCY = 4;
export const NOTIFY_QUEUE_LIMIT = 100;
export const NOTIFY_MAX_ATTEMPTS = 3;
const QUEUE_FULL_REASON = '队列已满';
const SHUTDOWN_REASON = '服务关闭';

interface QueueLog {
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

export interface QueueChannel {
  id: number;
  name?: string;
  type?: string;
}

export interface QueueResult {
  ok?: boolean;
  kind?: string;
  status?: number;
  message?: string;
}

export interface QueueRecord {
  eventType: string;
  objectName: unknown;
  channel: QueueChannel;
  result: 'sent' | 'failed' | 'skipped';
  reason: string;
  attempts: number;
  durationMs: number;
}

export interface QueueJobSpec {
  channel: QueueChannel;
  body: Record<string, unknown>;
  eventType: string;
  channelKey: string;
  claimed: boolean;
}

export interface DispatchOutcome {
  delivered: boolean;
  matched: number;
  queued: number;
  deliveredCount: number;
  failedCount: number;
  deliveredChannelIds: number[];
}

export interface EnqueueOptions {
  type: string;
  matched: number;
  queued?: number;
  onSettled?: ((outcome: DispatchOutcome) => void) | null;
}

export interface QueueDeps {
  log: QueueLog;
  deliver: (
    channel: QueueChannel,
    body: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<QueueResult>;
  isRetryable: (result: QueueResult, channelType?: string) => boolean;
  delayList: () => number[];
  errorText: (err: unknown) => string;
  sanitize: (value: unknown) => string;
  onRecord: (record: QueueRecord) => void;
  onRelease: (eventType: string, channelKey: string) => void;
}

interface DeliveryJob {
  spec: QueueJobSpec;
  attempts: number;
  startedAtMs: number | null;
  finalized: boolean;
  ok: boolean;
  abort: AbortController;
  done: Promise<void>;
  resolveDone: () => void;
}

interface JobState {
  jobs: DeliveryJob[];
  pending: Set<Promise<void>>;
  queue: DeliveryJob[];
  running: Set<DeliveryJob>;
  active: number;
  closing: boolean;
  closePromise: Promise<void> | null;
}

function errorName(err: unknown): string | undefined {
  const view = err as { name?: unknown } | null | undefined;
  return typeof view?.name === 'string' ? view.name : undefined;
}

function newJob(spec: QueueJobSpec): DeliveryJob {
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  return {
    spec,
    attempts: 0,
    startedAtMs: null,
    finalized: false,
    ok: false,
    abort: new AbortController(),
    done,
    resolveDone,
  };
}

function elapsedOf(job: DeliveryJob): number {
  if (job.startedAtMs === null) return 0;
  return Math.max(0, Math.round(Date.now() - job.startedAtMs));
}

function finalizeJob(
  deps: QueueDeps,
  job: DeliveryJob,
  result: 'sent' | 'failed' | 'skipped',
  reason: string,
  attempts: number,
  durationMs: number,
): void {
  if (job.finalized) return;
  job.finalized = true;
  job.ok = result === 'sent';
  deps.onRecord({
    eventType: job.spec.eventType,
    objectName: job.spec.body.objectName,
    channel: job.spec.channel,
    result,
    reason: result === 'sent' ? '' : deps.sanitize(reason),
    attempts,
    durationMs,
  });
  if (result !== 'sent' && job.spec.claimed) {
    deps.onRelease(job.spec.eventType, job.spec.channelKey);
  }
  job.resolveDone();
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(true);
  if (!(ms > 0)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function deliverWithRetry(deps: QueueDeps, job: DeliveryJob): Promise<QueueResult | null> {
  const delays = deps.delayList();
  const attemptsLimit = Math.min(NOTIFY_MAX_ATTEMPTS, 1 + delays.length);
  let last: QueueResult = { ok: false, kind: 'connect', status: 0, message: '发送失败' };
  for (let index = 0; index < attemptsLimit; index += 1) {
    if (job.finalized) return null;
    if (index > 0) {
      const aborted = await sleepAbortable(Number(delays[index - 1]) || 0, job.abort.signal);
      if (aborted || job.finalized) return null;
    }
    job.attempts = index + 1;
    try {
      last = await deps.deliver(job.spec.channel, job.spec.body, job.abort.signal);
    } catch (err) {
      last = { ok: false, kind: 'connect', status: 0, message: deps.errorText(err) };
    }
    if (job.finalized) return null;
    if (last.ok) break;
    if (!deps.isRetryable(last, job.spec.channel.type)) break;
  }
  return last;
}

async function executeJob(deps: QueueDeps, job: DeliveryJob): Promise<void> {
  if (job.finalized) {
    job.resolveDone();
    return;
  }
  job.startedAtMs = Date.now();
  try {
    const result = await deliverWithRetry(deps, job);
    if (job.finalized || !result) return;
    finalizeJob(
      deps,
      job,
      result.ok ? 'sent' : 'failed',
      result.ok ? '' : result.message || '发送失败',
      job.attempts,
      elapsedOf(job),
    );
  } catch (err) {
    if (job.finalized) return;
    finalizeJob(deps, job, 'failed', deps.errorText(err), job.attempts, elapsedOf(job));
  }
}

function startJob(state: JobState, deps: QueueDeps, job: DeliveryJob): void {
  state.active += 1;
  state.running.add(job);
  const work = executeJob(deps, job)
    .catch((err) => {
      deps.log.warn('通知任务执行失败', {
        eventType: job.spec.eventType,
        name: errorName(err),
      });
      finalizeJob(deps, job, 'skipped', SHUTDOWN_REASON, job.attempts, elapsedOf(job));
    })
    .finally(() => {
      state.running.delete(job);
      state.active = Math.max(0, state.active - 1);
      pump(state, deps);
    });
  void work.catch(() => {});
}

function pump(state: JobState, deps: QueueDeps): void {
  while (state.active < NOTIFY_CONCURRENCY && state.queue.length > 0) {
    const job = state.queue.shift();
    if (!job) break;
    if (job.finalized) continue;
    startJob(state, deps, job);
  }
}

function enqueueOne(state: JobState, deps: QueueDeps, job: DeliveryJob): 'queued' | 'dropped' {
  if (state.closing) {
    finalizeJob(deps, job, 'skipped', SHUTDOWN_REASON, 0, 0);
    return 'dropped';
  }
  if (state.active < NOTIFY_CONCURRENCY) {
    startJob(state, deps, job);
    return 'queued';
  }
  if (state.queue.length < NOTIFY_QUEUE_LIMIT) {
    state.queue.push(job);
    return 'queued';
  }
  finalizeJob(deps, job, 'skipped', QUEUE_FULL_REASON, 0, 0);
  return 'dropped';
}

function settleDispatch(
  state: JobState,
  deps: QueueDeps,
  jobs: DeliveryJob[],
  { type, matched, queued, onSettled }: EnqueueOptions,
): Promise<void> {
  const settled = Promise.all(jobs.map((job) => job.done)).then(() => {
    const deliveredCount = jobs.reduce((count, job) => count + (job.ok ? 1 : 0), 0);
    const outcome: DispatchOutcome = {
      delivered: deliveredCount > 0,
      matched,
      queued: Number(queued) || 0,
      deliveredCount,
      failedCount: Math.max(0, matched - deliveredCount),
      deliveredChannelIds: jobs.filter((job) => job.ok).map((job) => Number(job.spec.channel.id)),
    };
    if (typeof onSettled !== 'function') return;
    try {
      onSettled(outcome);
    } catch (err) {
      deps.log.warn('通知结果回调失败', { eventType: type, name: errorName(err) });
    }
  });
  state.pending.add(settled);
  void settled.finally(() => state.pending.delete(settled));
  return settled;
}

function enqueue(
  state: JobState,
  deps: QueueDeps,
  specs: QueueJobSpec[],
  options: EnqueueOptions,
): { queued: number; dropped: number } {
  const jobs = specs.map((spec) => newJob(spec));
  let queued = 0;
  let dropped = 0;
  for (const job of jobs) {
    if (enqueueOne(state, deps, job) === 'queued') queued += 1;
    else dropped += 1;
  }
  if (dropped > 0) {
    deps.log.warn('通知队列已满，已跳过溢出任务', { eventType: options.type, dropped });
  }
  settleDispatch(state, deps, jobs, { ...options, queued });
  return { queued, dropped };
}

async function waitPending(state: JobState, timeoutMs: number): Promise<void> {
  const budget = Math.max(0, Number(timeoutMs) || 0);
  const deadline = Date.now() + budget;
  while (state.pending.size > 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.min(remaining, 25));
    });
    try {
      await Promise.race([Promise.allSettled([...state.pending]), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

async function waitRunning(running: DeliveryJob[], budgetMs: number): Promise<void> {
  if (!running.length || budgetMs <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  try {
    await Promise.race([Promise.all(running.map((job) => job.done)), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function closeQueue(state: JobState, deps: QueueDeps, timeoutMs: number): Promise<void> {
  const budget = Math.max(0, Number(timeoutMs) || 0);
  const queued = state.queue.splice(0);
  for (const job of queued) finalizeJob(deps, job, 'skipped', SHUTDOWN_REASON, 0, 0);
  const running = [...state.running];
  // 预算为 0 时不等待，立即中止并同步写终态记录（避免关库前未落库）。
  if (budget > 0) await waitRunning(running, budget);
  let aborted = 0;
  for (const job of running) {
    if (job.finalized) continue;
    job.abort.abort();
    finalizeJob(deps, job, 'skipped', SHUTDOWN_REASON, job.attempts, elapsedOf(job));
    aborted += 1;
  }
  if (queued.length || aborted) {
    deps.log.warn('通知关闭：未完成任务已跳过', { queued: queued.length, aborted });
  }
  await Promise.allSettled([...state.pending]);
}

export function createDeliveryQueue(deps: QueueDeps) {
  const state: JobState = {
    jobs: [],
    pending: new Set<Promise<void>>(),
    queue: [],
    running: new Set<DeliveryJob>(),
    active: 0,
    closing: false,
    closePromise: null,
  };
  return {
    enqueue: (specs: QueueJobSpec[], options: EnqueueOptions) =>
      enqueue(state, deps, specs, options),
    flush: (timeoutMs = 2000) => waitPending(state, timeoutMs),
    close: (timeoutMs = 500) => {
      if (state.closePromise) return state.closePromise;
      state.closing = true;
      state.closePromise = closeQueue(state, deps, timeoutMs);
      return state.closePromise;
    },
    isClosing: () => state.closing,
    queueDepth: () => state.queue.length,
    activeCount: () => state.active,
  };
}
