/*
 * 订阅体检进程内作业（01 §4；订阅作业不落统一表，TTL 10 分钟/重启 404）。
 * 占位先于 await；取消在返回前冻结终态；取消后 worker 不再累计计数。
 * 终态（cancelled/failed/finished）由 `finished` 闩锁一次性冻结：等待引擎列表
 * 期间被取消时，completeStart 的 queued→running 是 CAS 失败，绝不复活终态。
 */
import { HttpError } from '../../../infra/errors.js';
import { newCheckRunId } from '../ids.js';
import { firstUrlLine, hostOf, signatureOf } from './helpers.js';
import { notifySubscriptionThreshold } from './notify.js';
import { pendingCleanupNames } from '../../b3b/subscriptions/repository.js';
import { insertCheckRow } from './rows.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { SubscriptionLike } from './directory.js';
import type { SubscriptionProbeFn, SubscriptionProbeOutcome } from './probe.js';

const RUN_STATE_TTL_MS = 10 * 60 * 1000;
const RUN_BUDGET_MS = 90 * 1000;
const PROBE_TIMEOUT_MS = 10 * 1000;
const CONCURRENCY = 3;
const DISPOSE_BUDGET_MS = 1000;

type DispatchFn = (payload: { [key: string]: unknown }) => unknown;

export interface SubscriptionRunItem {
  subscriptionId: string;
  name: string;
  displayName: string;
  status: string;
  errorKind: string;
  errorCode: string;
  reason: string;
}

export interface SubscriptionRunSummary {
  ok: number;
  failed: number;
  incomplete: number;
  skippedRecent: number;
  items: SubscriptionRunItem[];
}

export interface SubscriptionScope {
  mode: string;
  subscriptionIds: string[];
}

export interface SubscriptionRunState {
  id: string;
  type: string;
  status: string;
  scope: SubscriptionScope;
  createdAt: string;
  startedAt: string;
  finishedAt: string;
  cancelledAt: string;
  total: number;
  checked: number;
  summary: SubscriptionRunSummary;
  error: { code: string; message: string } | null;
  finished: boolean;
  cancelled: boolean;
  timedOut: boolean;
  controller: AbortController;
  db?: PlatformDatabase;
  trigger?: string;
}

export interface SubscriptionRunEntry {
  name: string;
  displayName: string;
  url: string;
  ua: string;
  noFlow: boolean;
  host: string;
  signature: string;
}

interface SubscriptionRunsContext {
  db: PlatformDatabase;
  directory: { list(): Promise<SubscriptionLike[]> };
  probe: SubscriptionProbeFn;
  notify: DispatchFn | null;
  clock: () => number;
  runs: Map<string, SubscriptionRunState>;
  workers: Map<string, Promise<void>>;
  budget: number;
  ttl: number;
  stopping: boolean;
}

interface SubscriptionWorkerContext {
  db: PlatformDatabase;
  probe: SubscriptionProbeFn;
  notify: DispatchFn | null;
  now: () => number;
  deadlineAt: number;
}

export interface SubscriptionRuns {
  start(input?: {
    scope?: { mode?: unknown; subscriptionIds?: unknown };
  }): Promise<SubscriptionRunState>;
  get(id: unknown): SubscriptionRunState;
  cancel(id: unknown): { state: SubscriptionRunState; firstTime: boolean };
  list(): SubscriptionRunState[];
  active(): SubscriptionRunState | null;
  prune(now?: number): void;
  dispose(options?: { budgetMs?: number } | number): Promise<void>;
  runs: Map<string, SubscriptionRunState>;
}

function emptySummary(items: SubscriptionRunItem[]): SubscriptionRunSummary {
  return { ok: 0, failed: 0, incomplete: 0, skippedRecent: 0, items };
}

function newState({ scope, now }: { scope: SubscriptionScope; now: number }): SubscriptionRunState {
  return {
    id: newCheckRunId('subscription', now),
    type: 'subscription',
    status: 'queued',
    scope,
    createdAt: new Date(now).toISOString(),
    startedAt: '',
    finishedAt: '',
    cancelledAt: '',
    total: 0,
    checked: 0,
    summary: emptySummary([]),
    error: null,
    finished: false,
    cancelled: false,
    timedOut: false,
    controller: new AbortController(),
  };
}

function invalidSelected(index: number): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: `body.scope.subscriptionIds[${index}]`, message: '订阅不存在' }],
  });
}

function localSelected(index: number): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: `body.scope.subscriptionIds[${index}]`, message: '本地订阅无需体检' }],
  });
}

function selectTargets(
  subscriptions: SubscriptionLike[],
  scope: SubscriptionScope,
  pending: Set<string>,
): SubscriptionLike[] {
  if (scope.mode === 'all') {
    return subscriptions.filter(
      (item) => item.enabled && item.source !== 'local' && !pending.has(item.name),
    );
  }
  const byId = new Map(subscriptions.map((item) => [itemId(item), item]));
  const selected: SubscriptionLike[] = [];
  const seen = new Set();
  for (const [index, id] of scope.subscriptionIds.entries()) {
    const subscription = byId.get(id);
    if (!subscription || pending.has(subscription.name)) throw invalidSelected(index);
    if (subscription.source === 'local') throw localSelected(index);
    if (seen.has(subscription.name)) continue;
    seen.add(subscription.name);
    selected.push(subscription);
  }
  return selected;
}

function itemId(subscription: SubscriptionLike): string {
  return subscription.subscriptionId || '';
}

function initialItems(selected: SubscriptionLike[]): SubscriptionRunItem[] {
  return selected.map((subscription) => ({
    subscriptionId: itemId(subscription),
    name: subscription.name,
    displayName: subscription.displayName || subscription.name,
    status: 'pending',
    errorKind: '',
    errorCode: '',
    reason: '',
  }));
}

function setTerminal(
  state: SubscriptionRunState,
  status: string,
  now: number,
  { error = null }: { error?: { code: string; message: string } | null } = {},
): void {
  if (state.finished) return;
  state.finished = true;
  state.status = status;
  state.finishedAt = new Date(now).toISOString();
  if (status === 'cancelled') state.cancelledAt = state.finishedAt;
  state.error = error;
  try {
    state.controller.abort();
  } catch {
    /* ignore */
  }
}

function failState(state: SubscriptionRunState, code: string, now: number): void {
  if (state.finished) return;
  for (const item of state.summary.items) {
    if (item.status === 'pending' || item.status === 'running') item.status = 'incomplete';
  }
  state.summary.incomplete = state.summary.items.filter(
    (item) => item.status === 'incomplete',
  ).length;
  setTerminal(state, 'failed', now, {
    error: { code, message: code === 'check_run_timeout' ? '体检批次超时' : '体检批次失败' },
  });
}

function recordOutcome(
  db: PlatformDatabase,
  state: SubscriptionRunState,
  entry: SubscriptionRunEntry,
  outcome: { probe: SubscriptionProbeOutcome },
  now: number,
): boolean {
  if (state.finished) return false;
  if (pendingCleanupNames(db).has(entry.name)) {
    const pendingItem = state.summary.items.find((candidate) => candidate.name === entry.name);
    if (pendingItem) {
      pendingItem.status = 'skipped';
      pendingItem.reason = '已跳过';
    }
    state.checked += 1;
    state.summary.incomplete += 1;
    return false;
  }
  const item = state.summary.items.find((candidate) => candidate.name === entry.name);
  const ok = outcome.probe.status === 'ok';
  if (item) {
    item.status = ok ? 'ok' : 'failed';
    item.errorKind = outcome.probe.kind || '';
    item.errorCode = outcome.probe.errorCode || '';
    item.reason = ok ? '' : '体检失败';
  }
  state.checked += 1;
  if (ok) state.summary.ok += 1;
  else state.summary.failed += 1;
  insertCheckRow(
    db,
    {
      name: entry.name,
      displayName: entry.displayName,
      trigger: state.trigger,
      status: outcome.probe.status,
      httpStatus: outcome.probe.httpStatus,
      ttfbMs: outcome.probe.ttfbMs,
      errorKind: outcome.probe.kind,
      errorCode: outcome.probe.errorCode,
      host: outcome.probe.host || entry.host,
      contentType: outcome.probe.contentType,
      userinfo: outcome.probe.userinfo,
      noFlow: entry.noFlow,
      signature: entry.signature,
    },
    { now },
  );
  return true;
}

function recordFailure(
  state: SubscriptionRunState,
  entry: SubscriptionRunEntry,
  err: unknown,
): void {
  if (state.finished) return;
  const item = state.summary.items.find((candidate) => candidate.name === entry.name);
  const skipped = err instanceof HttpError && (err.status === 404 || err.status === 409);
  if (item) {
    item.status = skipped ? 'skipped' : 'failed';
    item.reason = skipped ? '已跳过' : '体检异常';
  }
  state.checked += 1;
  if (skipped) state.summary.incomplete += 1;
  else state.summary.failed += 1;
}

async function runWorker(
  ctx: SubscriptionWorkerContext,
  state: SubscriptionRunState,
  queue: SubscriptionRunEntry[],
): Promise<void> {
  while (queue.length) {
    if (state.finished || state.cancelled) return;
    if (ctx.now() >= ctx.deadlineAt) {
      state.timedOut = true;
      failState(state, 'check_run_timeout', ctx.now());
      return;
    }
    const entry = queue.shift();
    if (!entry) return;
    const item = state.summary.items.find((candidate) => candidate.name === entry.name);
    if (item) item.status = 'running';
    try {
      const probe = await ctx.probe(entry.url, {
        ua: entry.ua,
        timeoutMs: Math.max(1, Math.min(PROBE_TIMEOUT_MS, ctx.deadlineAt - ctx.now())),
        signal: state.controller.signal,
      });
      const recorded = recordOutcome(ctx.db, state, entry, { probe }, ctx.now());
      if (recorded && probe.status === 'ok') {
        const notifyProbe = { ...probe, noFlow: Boolean(entry.noFlow) };
        notifySubscriptionThreshold({
          db: ctx.db,
          dispatch: ctx.notify,
          entry,
          probe: notifyProbe,
          now: ctx.now(),
        });
      }
    } catch (err) {
      recordFailure(state, entry, err);
    }
  }
}

function entryFor(subscription: SubscriptionLike): SubscriptionRunEntry {
  return {
    name: subscription.name,
    displayName: subscription.displayName || subscription.name,
    url: subscription.url,
    ua: subscription.ua,
    noFlow: subscription.noFlow,
    host: hostOf(firstUrlLine(subscription.url)),
    signature: signatureOf({
      url: subscription.url,
      ua: subscription.ua,
      noFlow: subscription.noFlow,
    }),
  };
}

function pruneRuns(ctx: SubscriptionRunsContext, now = ctx.clock()): void {
  for (const [id, state] of ctx.runs) {
    const finishedAt = Date.parse(state.finishedAt || '');
    if (state.finished && Number.isFinite(finishedAt) && now - finishedAt > ctx.ttl) {
      ctx.runs.delete(id);
    }
  }
}

function activeState(ctx: SubscriptionRunsContext): SubscriptionRunState | null {
  for (const state of ctx.runs.values()) {
    if (!state.finished) return state;
  }
  return null;
}

function requireState(ctx: SubscriptionRunsContext, id: unknown): SubscriptionRunState {
  pruneRuns(ctx);
  const state = ctx.runs.get(String(id));
  if (!state) {
    throw new HttpError(404, '体检作业不存在或已过期', { code: 'check_run_not_found' });
  }
  return state;
}

function normalizeStartScope(scope: {
  mode?: unknown;
  subscriptionIds?: unknown;
}): SubscriptionScope {
  return {
    mode: scope.mode === 'selected' ? 'selected' : 'all',
    subscriptionIds:
      scope.mode === 'selected' && Array.isArray(scope.subscriptionIds)
        ? [...new Set(scope.subscriptionIds.map(String))]
        : [],
  };
}

function completeStart(
  ctx: SubscriptionRunsContext,
  state: SubscriptionRunState,
  selected: SubscriptionLike[],
  now: number,
): SubscriptionRunState {
  // CAS：只有占位仍为 queued 且未被终态闩锁冻结时才允许转 running。
  // 等待 directory.list() 期间取消/失败已写入终态时，这里直接返回该终态。
  if (state.finished || state.status !== 'queued') return state;
  const items = initialItems(selected);
  state.summary = emptySummary(items);
  state.total = selected.length;
  state.status = 'running';
  state.startedAt = new Date(now).toISOString();
  const entries = selected.map((subscription) => entryFor(subscription));
  const workerCtx: SubscriptionWorkerContext = {
    db: ctx.db,
    probe: ctx.probe,
    notify: ctx.notify,
    now: ctx.clock,
    deadlineAt: now + ctx.budget,
  };
  const queue = entries.slice();
  const workers = Math.min(CONCURRENCY, queue.length);
  const workerPromise = Promise.all(
    Array.from({ length: workers }, () => runWorker(workerCtx, state, queue)),
  )
    .then(() => {
      if (state.finished) return;
      setTerminal(state, 'finished', ctx.clock());
    })
    .catch(() => failState(state, 'internal_error', ctx.clock()));
  ctx.workers.set(state.id, workerPromise);
  void workerPromise.then(() => {
    if (ctx.workers.get(state.id) === workerPromise) ctx.workers.delete(state.id);
  });
  return state;
}

async function startRun(
  ctx: SubscriptionRunsContext,
  input: { scope?: { mode?: unknown; subscriptionIds?: unknown } } = {},
): Promise<SubscriptionRunState> {
  if (ctx.stopping)
    throw new HttpError(409, '服务正在关闭，不能启动体检批次', { code: 'conflict' });
  const now = ctx.clock();
  pruneRuns(ctx, now);
  const active = activeState(ctx);
  if (active) {
    throw new HttpError(409, '已有订阅体检作业在运行', {
      code: 'check_run_active',
      details: { activeRunId: active.id },
    });
  }
  const scope = normalizeStartScope(input.scope || { mode: 'all' });
  const state = newState({ scope, now });
  state.db = ctx.db;
  state.trigger = 'check_run';
  ctx.runs.set(state.id, state);
  try {
    const subscriptions = await ctx.directory.list();
    const selected = selectTargets(subscriptions, scope, pendingCleanupNames(ctx.db));
    if (!selected.length) {
      throw new HttpError(409, '没有可体检的订阅', { code: 'check_scope_empty' });
    }
    return completeStart(ctx, state, selected, now);
  } catch (err) {
    // 取消已冻结终态时保留该作业（取消响应已 200），创建请求以已取消视图返回；
    // 只有非终态占位才按原语义删除，避免泄漏孤儿作业。
    if (state.finished) return state;
    ctx.runs.delete(state.id);
    throw err;
  }
}

function cancelState(state: SubscriptionRunState, now: number): boolean {
  if (state.finished) return false;
  for (const item of state.summary.items) {
    if (item.status === 'pending' || item.status === 'running') item.status = 'skipped';
  }
  state.cancelled = true;
  setTerminal(state, 'cancelled', now);
  return true;
}

function cancelRun(
  ctx: SubscriptionRunsContext,
  id: unknown,
): { state: SubscriptionRunState; firstTime: boolean } {
  const state = requireState(ctx, id);
  if (state.finished) {
    if (state.status === 'cancelled') return { state, firstTime: false };
    throw new HttpError(409, '作业已结束，不能取消', {
      code: 'invalid_state_transition',
      details: { status: state.status },
    });
  }
  cancelState(state, ctx.clock());
  return { state, firstTime: true };
}

function disposeBudget(options?: { budgetMs?: number } | number): number {
  const raw = typeof options === 'number' ? options : options?.budgetMs;
  if (raw === undefined) return DISPOSE_BUDGET_MS;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(0, value) : DISPOSE_BUDGET_MS;
}

async function waitSettled(promises: Promise<unknown>[], budgetMs: number): Promise<void> {
  const tasks = promises.map((item) => Promise.resolve(item).catch(() => {}));
  if (!tasks.length || budgetMs <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
    timer.unref?.();
  });
  try {
    await Promise.race([Promise.all(tasks).then(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function disposeRuns(
  ctx: SubscriptionRunsContext,
  options?: { budgetMs?: number } | number,
): Promise<void> {
  if (ctx.stopping) return;
  ctx.stopping = true;
  const now = ctx.clock();
  for (const state of [...ctx.runs.values()]) {
    if (!state.finished) cancelState(state, now);
  }
  await waitSettled([...ctx.workers.values()], disposeBudget(options));
}

export function createSubscriptionRuns({
  db,
  directory,
  probe,
  notify = null,
  clock = Date.now,
  runBudgetMs,
  runTtlMs,
}: {
  db?: PlatformDatabase;
  directory?: { list(): Promise<SubscriptionLike[]> };
  probe?: SubscriptionProbeFn;
  notify?: DispatchFn | null;
  clock?: () => number;
  runBudgetMs?: number;
  runTtlMs?: number;
} = {}): SubscriptionRuns {
  if (!db) throw new Error('订阅作业需要 db');
  if (!directory) throw new Error('订阅作业需要目录');
  if (typeof probe !== 'function') throw new Error('订阅作业需要 probe');
  const ctx: SubscriptionRunsContext = {
    db,
    directory,
    probe,
    notify: typeof notify === 'function' ? notify : null,
    clock,
    runs: new Map(),
    workers: new Map(),
    budget: Number(runBudgetMs) || RUN_BUDGET_MS,
    ttl: Number(runTtlMs) || RUN_STATE_TTL_MS,
    stopping: false,
  };
  return {
    start: (input) => startRun(ctx, input),
    get: (id) => requireState(ctx, id),
    cancel: (id) => cancelRun(ctx, id),
    list: () => {
      pruneRuns(ctx);
      return [...ctx.runs.values()];
    },
    active: () => activeState(ctx),
    prune: (now) => pruneRuns(ctx, now),
    dispose: (options) => disposeRuns(ctx, options),
    runs: ctx.runs,
  };
}

export { RUN_STATE_TTL_MS, RUN_BUDGET_MS };
