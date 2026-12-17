/* TVBox 体检作业（DB 持久 + 进程内执行器；可选频道抽检）。 */
import { HttpError } from '../../../infra/errors.js';
import { newCheckRunId } from '../ids.js';
import { tvboxRunView } from '../check-run-view.js';
import { buildTvboxUniverse } from './universe.js';
import { findResourceRowById } from '../repository.js';
import {
  DEFAULT_TIMING,
  DEFAULT_TVBOX_UA,
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_SAMPLE_MAX,
  TVBOX_SAMPLE_PER_LIST,
} from './constants.js';
import { insertRunRow } from './rows.js';
import { executeRun, finalizeRun } from './execute.js';
import type { CheckRunView } from '../check-run-view.js';
import type { TvboxFetchDeps, TvboxFetchOutcome } from './fetch.js';
import type { TvboxLiveChannel } from './live-parse.js';
import type { TvboxProbeOptions } from './probe.js';
import type { TvboxCheckRunRow } from './rows.js';
import type { TvboxScope, TvboxScopeInput, TvboxScopedTarget } from './universe.js';
import type { TvboxTiming } from './constants.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface TvboxRunState {
  id: string;
  type: string;
  status: string;
  trigger: string;
  scope: TvboxScope;
  createdAt: string;
  startedAt: string;
  finishedAt: string;
  finished: boolean;
  cancelled: boolean;
  timedOut: boolean;
  capReached: boolean;
  total: number;
  checked: number;
  passed: number;
  suspect: number;
  suspectNames: string[];
  unknown: number;
  requestCount: number;
  requestLimit: number;
  truncatedTargets: number;
  sampleChannels: boolean;
  liveLists: number;
  channels: number;
  badLines: number;
  liveResults: Array<{ channels: Array<TvboxLiveChannel & { id?: number }> }>;
  queue: TvboxScopedTarget[];
  targetTimers: Map<string, NodeJS.Timeout>;
  hostNext: Map<string, number>;
  controller: AbortController;
  runDeadlineAt?: number;
  deadlineTimer?: NodeJS.Timeout;
}

export interface TvboxStartInput {
  scope?: TvboxScopeInput;
  trigger?: string;
}

export interface TvboxRunsContext {
  db: PlatformDatabase;
  probeTarget(target: TvboxScopedTarget, options: TvboxProbeOptions): Promise<TvboxFetchOutcome>;
  notify: ((payload: { [key: string]: unknown }) => unknown) | null;
  fetchImpl: TvboxFetchDeps['fetchImpl'];
  assertSafeUrl: TvboxFetchDeps['assertSafeUrl'];
  now: () => number;
  clock: () => number;
  nowIso: () => string;
  timing: TvboxTiming;
  DEFAULT_TVBOX_UA: string;
  sampleMax: number;
  samplePerList: number;
  maxRequests: number;
  maxTargets: number;
  activeRuns: Map<string, TvboxRunState>;
  pending: Map<string, Promise<void>>;
  activeRunId: string;
  stopping: boolean;
  clearActive?: (state: TvboxRunState) => void;
}

const DISPOSE_BUDGET_MS = 1000;

export interface TvboxRuns {
  start(input?: TvboxStartInput): {
    state: TvboxRunState;
    remaining: number;
    truncatedTargets: number;
  };
  get(id: unknown): CheckRunView | null;
  cancel(id: unknown): { view: CheckRunView | null; firstTime: boolean };
  list(): Array<{ row: TvboxCheckRunRow; state: TvboxRunState | null }>;
  active(): TvboxRunState | null;
  dispose(options?: { budgetMs?: number } | number): Promise<void>;
  activeRuns: Map<string, TvboxRunState>;
  clearActive(state: TvboxRunState): void;
}

export interface TvboxRunsOptions {
  db?: PlatformDatabase;
  probeTarget?: (
    target: TvboxScopedTarget,
    options: TvboxProbeOptions,
  ) => Promise<TvboxFetchOutcome>;
  notify?: ((payload: { [key: string]: unknown }) => unknown) | null;
  fetchImpl?: TvboxFetchDeps['fetchImpl'];
  assertSafeUrl?: TvboxFetchDeps['assertSafeUrl'];
  clock?: () => number;
  timing?: TvboxTiming;
  maxRequests?: number;
  maxTargets?: number;
}

function activeState(ctx: TvboxRunsContext): TvboxRunState | null {
  return ctx.activeRunId ? ctx.activeRuns.get(ctx.activeRunId) || null : null;
}

function setActive(ctx: TvboxRunsContext, state: TvboxRunState): void {
  ctx.activeRuns.set(state.id, state);
  ctx.activeRunId = state.id;
}

function clearActive(ctx: TvboxRunsContext, state: TvboxRunState): void {
  if (ctx.activeRunId === state.id) ctx.activeRunId = '';
  ctx.activeRuns.delete(state.id);
}

function requireRow(ctx: TvboxRunsContext, id: unknown): TvboxCheckRunRow | null {
  return (
    (ctx.db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(String(id)) as
      TvboxCheckRunRow | undefined) || null
  );
}

function assertSelectedResources(ctx: TvboxRunsContext, scope: TvboxScope): void {
  if (scope.mode !== 'selected') return;
  for (const [index, id] of scope.resourceIds.entries()) {
    const row = findResourceRowById(ctx.db, id);
    if (!row || row.kind !== 'tvbox_json') {
      throw new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [
          { path: `body.scope.resourceIds[${index}]`, message: '资源不存在或不是 TVBox 源' },
        ],
      });
    }
  }
}

function buildState(
  ctx: TvboxRunsContext,
  universe: ReturnType<typeof buildTvboxUniverse>,
  trigger: string,
  now: number,
): TvboxRunState {
  return {
    id: newCheckRunId('tvbox', now),
    type: 'tvbox',
    status: 'running',
    trigger,
    scope: universe.scope,
    createdAt: new Date(now).toISOString(),
    startedAt: new Date(now).toISOString(),
    finishedAt: '',
    finished: false,
    cancelled: false,
    timedOut: false,
    capReached: false,
    total: universe.targets.length,
    checked: 0,
    passed: 0,
    suspect: 0,
    suspectNames: [],
    unknown: 0,
    requestCount: 0,
    // 01 §8 冻结 1200；不做 max(1200, targets*2) 放宽，超限即 capReached 并停止推进。
    requestLimit: ctx.maxRequests,
    truncatedTargets: universe.truncatedTargets,
    sampleChannels: universe.scope.sampleChannels,
    liveLists: 0,
    channels: 0,
    badLines: 0,
    liveResults: [],
    queue: universe.targets.slice(0, ctx.maxTargets),
    targetTimers: new Map(),
    hostNext: new Map(),
    controller: new AbortController(),
  };
}

function startRun(
  ctx: TvboxRunsContext,
  { scope = {}, trigger = 'manual' }: TvboxStartInput = {},
): { state: TvboxRunState; remaining: number; truncatedTargets: number } {
  if (ctx.stopping)
    throw new HttpError(409, '服务正在关闭，不能启动体检批次', { code: 'conflict' });
  const current = activeState(ctx);
  if (current && !current.finished) {
    throw new HttpError(409, '已有 TVBox 体检作业在运行', {
      code: 'check_run_active',
      details: { activeRunId: current.id },
    });
  }
  const universe = buildTvboxUniverse(ctx.db, { scope });
  assertSelectedResources(ctx, universe.scope);
  if (!universe.targets.length) {
    throw new HttpError(409, '所选 TVBox 资源没有可体检目标', { code: 'check_scope_empty' });
  }
  const now = ctx.clock();
  const state = buildState(ctx, universe, trigger, now);
  insertRunRow(
    ctx.db,
    state,
    universe.scope,
    universe.scope.resourceIds,
    universe.resources.map((resource) => resource.name).slice(0, 50),
  );
  setActive(ctx, state);
  const task = executeRun(
    { ...ctx, clearActive: (target) => clearActive(ctx, target) },
    state,
  ).catch(() => {
    finalizeRun(ctx, state, ctx.clock(), { interrupted: true });
    clearActive(ctx, state);
  });
  ctx.pending.set(state.id, task);
  void task.then(() => {
    if (ctx.pending.get(state.id) === task) ctx.pending.delete(state.id);
  });
  return {
    state,
    remaining: Math.max(0, universe.totalResources - universe.resources.length),
    truncatedTargets: universe.truncatedTargets,
  };
}

function getRun(ctx: TvboxRunsContext, id: unknown): CheckRunView | null {
  const state = ctx.activeRuns.get(String(id)) || null;
  const row = requireRow(ctx, id);
  if (!row) throw new HttpError(404, '体检作业不存在', { code: 'check_run_not_found' });
  return tvboxRunView(row, state);
}

function cancelRun(
  ctx: TvboxRunsContext,
  id: unknown,
): { view: CheckRunView | null; firstTime: boolean } {
  const state = ctx.activeRuns.get(String(id)) || null;
  const row = requireRow(ctx, id);
  if (!row) throw new HttpError(404, '体检作业不存在', { code: 'check_run_not_found' });
  if (state && !state.finished) {
    if (state.cancelled) return { view: tvboxRunView(row, state), firstTime: false };
    state.cancelled = true;
    finalizeRun(ctx, state, ctx.clock());
    clearActive(ctx, state);
    return { view: tvboxRunView(requireRow(ctx, id), state), firstTime: true };
  }
  if (row.cancelled) return { view: tvboxRunView(row, null), firstTime: false };
  const view = tvboxRunView(row, null);
  throw new HttpError(409, '作业已结束，不能取消', {
    code: 'invalid_state_transition',
    details: { status: view.status },
  });
}

function listRuns(
  ctx: TvboxRunsContext,
): Array<{ row: TvboxCheckRunRow; state: TvboxRunState | null }> {
  return (
    ctx.db
      .prepare('SELECT * FROM tvbox_check_runs ORDER BY started_at DESC')
      .all() as TvboxCheckRunRow[]
  ).map((row) => ({ row, state: ctx.activeRuns.get(row.run_id) || null }));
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
  ctx: TvboxRunsContext,
  options?: { budgetMs?: number } | number,
): Promise<void> {
  if (ctx.stopping) return;
  ctx.stopping = true;
  const now = ctx.clock();
  for (const state of [...ctx.activeRuns.values()]) {
    if (!state.finished) {
      try {
        finalizeRun(ctx, state, now, { interrupted: true });
      } catch {
        /* DB 不可写时仍清理内存态，避免关闭挂起 */
      }
      state.status = 'failed';
    }
    clearActive(ctx, state);
  }
  await waitSettled([...ctx.pending.values()], disposeBudget(options));
}

export function createTvboxRuns({
  db,
  probeTarget,
  notify = null,
  fetchImpl,
  assertSafeUrl,
  clock = Date.now,
  timing = DEFAULT_TIMING,
  maxRequests = TVBOX_CHECK_MAX_REQUESTS,
  maxTargets = TVBOX_CHECK_MAX_TARGETS,
}: TvboxRunsOptions = {}): TvboxRuns {
  if (!db) throw new Error('TVBox 作业需要 db');
  if (typeof probeTarget !== 'function') throw new Error('TVBox 作业需要 probeTarget');
  const ctx: TvboxRunsContext = {
    db,
    probeTarget,
    notify: typeof notify === 'function' ? notify : null,
    now: clock,
    clock,
    nowIso: () => new Date(clock()).toISOString(),
    timing,
    // 与 base 相同：这两项是可选透传（run.ts 内不读取，缺省时运行期即 undefined）；
    // 下游 probeTarget 由组合根注入，createTvboxService 已在装配期拒绝非函数。
    fetchImpl: fetchImpl as TvboxFetchDeps['fetchImpl'],
    assertSafeUrl: assertSafeUrl as TvboxFetchDeps['assertSafeUrl'],
    DEFAULT_TVBOX_UA,
    sampleMax: TVBOX_SAMPLE_MAX,
    samplePerList: TVBOX_SAMPLE_PER_LIST,
    maxRequests,
    maxTargets,
    activeRuns: new Map(),
    pending: new Map(),
    activeRunId: '',
    stopping: false,
  };
  return {
    start: (input) => startRun(ctx, input),
    get: (id) => getRun(ctx, id),
    cancel: (id) => cancelRun(ctx, id),
    list: () => listRuns(ctx),
    active: () => activeState(ctx),
    dispose: (options) => disposeRuns(ctx, options),
    activeRuns: ctx.activeRuns,
    clearActive: (state) => clearActive(ctx, state),
  };
}
