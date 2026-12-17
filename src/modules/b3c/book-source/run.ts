/* 书源体检作业（DB 持久 + 进程内执行器；取消在返回前冻结终态）。 */
import { HttpError } from '../../../infra/errors.js';
import { newCheckRunId } from '../ids.js';
import { bookSourceRunView } from '../check-run-view.js';
import { buildBookSourceUniverse } from './universe.js';
import { findResourceRowById } from '../repository.js';
import { LEGADO_BOOK_SOURCE_KIND } from '../../legado/core/index.js';
import {
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  DEFAULT_TIMING,
} from './constants.js';
import { latestMap, runLimitState } from './rows.js';
import { executeRun, finalizeRun, insertRunRow } from './execute.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { BookSourceTiming } from './constants.js';
import type { BookSourceCheckResult, BookSourceCheckRow, BookSourceCheckRunRow } from './rows.js';
import type { BookSourceEntry, BookSourceUniverse } from './universe.js';
import type { BookSourceProbeOptions } from './probe.js';

export interface BookSourceRunState {
  id: string;
  type: string;
  status: string;
  trigger: string;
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
  unknown: number;
  suspectCollections: string[];
  scope: { mode: string; resourceIds: number[] };
  requestCount: number;
  requestLimit: number;
  queue: BookSourceEntry[];
  sourceTimers: Map<string, NodeJS.Timeout>;
  hostNext: Map<string, number>;
  controller: AbortController;
  runDeadlineAt?: number;
  deadlineTimer?: NodeJS.Timeout;
  active?: boolean;
  errorCode?: string;
}

export interface BookSourceStartInput {
  scope?: { mode?: unknown; resourceIds?: unknown };
  trigger?: string;
}

interface BookSourceRunsContext {
  db: PlatformDatabase;
  probeEntry(
    entry: BookSourceEntry,
    options: BookSourceProbeOptions,
  ): Promise<BookSourceCheckResult>;
  notify: ((payload: { [key: string]: unknown }) => unknown) | null;
  clock: () => number;
  now: () => number;
  timing: BookSourceTiming;
  maxSources: number;
  maxRequests: number;
  activeRuns: Map<string, BookSourceRunState>;
  pending: Map<string, Promise<void>>;
  activeRunId: string;
  stopping: boolean;
}

const DISPOSE_BUDGET_MS = 1000;

function normalizeScope(scope: { mode?: unknown; resourceIds?: unknown } = {}): {
  mode: string;
  resourceIds: number[];
} {
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const resourceIds = Array.isArray(scope.resourceIds)
    ? [...new Set(scope.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  return { mode, resourceIds };
}

function assertSelectedResources(
  db: PlatformDatabase,
  scope: { mode: string; resourceIds: number[] },
): void {
  if (scope.mode !== 'selected') return;
  for (const [index, id] of scope.resourceIds.entries()) {
    const row = findResourceRowById(db, id);
    if (!row || row.kind !== LEGADO_BOOK_SOURCE_KIND) {
      throw new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [
          { path: `body.scope.resourceIds[${index}]`, message: '资源不存在或不是书源合集' },
        ],
      });
    }
  }
}

function checkableEntries(universe: BookSourceUniverse): BookSourceEntry[] {
  return universe.sources.filter((entry) => !entry.disabled);
}

function sortForCheck(
  entries: BookSourceEntry[],
  latest: Map<string, BookSourceCheckRow>,
): BookSourceEntry[] {
  return [...entries].sort((a, b) => {
    const aAt = Date.parse(latest.get(a.hash)?.checked_at || '') || 0;
    const bAt = Date.parse(latest.get(b.hash)?.checked_at || '') || 0;
    if (aAt !== bAt) return aAt - bAt;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });
}

function normalizeStartScope(scope: { mode?: unknown; resourceIds?: unknown }): {
  mode: string;
  resourceIds: number[];
} {
  return normalizeScope(scope);
}

function activeState(ctx: BookSourceRunsContext): BookSourceRunState | null {
  return ctx.activeRunId ? ctx.activeRuns.get(ctx.activeRunId) || null : null;
}

function setActive(ctx: BookSourceRunsContext, state: BookSourceRunState): void {
  ctx.activeRuns.set(state.id, state);
  ctx.activeRunId = state.id;
}

function clearActive(ctx: BookSourceRunsContext, state: BookSourceRunState): void {
  if (ctx.activeRunId === state.id) ctx.activeRunId = '';
  ctx.activeRuns.delete(state.id);
}

function requireView(
  ctx: BookSourceRunsContext,
  id: unknown,
): { state: BookSourceRunState | null; row: BookSourceCheckRunRow } {
  const text = String(id ?? '');
  const state = ctx.activeRuns.get(text) || null;
  const row = ctx.db.prepare('SELECT * FROM book_source_check_runs WHERE run_id = ?').get(text) as
    BookSourceCheckRunRow | undefined;
  if (!row) throw new HttpError(404, '体检作业不存在', { code: 'check_run_not_found' });
  return { state, row };
}

function assertStartable(
  ctx: BookSourceRunsContext,
  normalized: { mode: string; resourceIds: number[] },
  trigger: string,
  now: number,
): { universe: BookSourceUniverse; entries: BookSourceEntry[] } {
  const active = activeState(ctx);
  if (active && !active.finished) {
    throw new HttpError(409, '已有书源体检作业在运行', {
      code: 'check_run_active',
      details: { activeRunId: active.id },
    });
  }
  assertSelectedResources(ctx.db, normalized);
  const universe = buildBookSourceUniverse(ctx.db, {
    resourceIds: normalized.mode === 'selected' ? normalized.resourceIds : null,
  });
  const entries = checkableEntries(universe);
  if (!entries.length) {
    throw new HttpError(409, '所选合集没有可体检的书源', { code: 'check_scope_empty' });
  }
  if (trigger !== 'auto') {
    const limit = runLimitState(ctx.db, ctx.timing, now, 'manual');
    if (limit.limited) {
      throw new HttpError(429, '手动体检每 5 分钟只能发起一次', {
        code: 'rate_limited',
        retryAfterSeconds: limit.retryAfterSeconds,
        details: { nextAllowedAt: limit.nextAllowedAt },
      });
    }
  }
  return { universe, entries };
}

function buildRunState(
  ctx: BookSourceRunsContext,
  normalized: { mode: string; resourceIds: number[] },
  selected: BookSourceEntry[],
  trigger: string,
  now: number,
): BookSourceRunState {
  return {
    id: newCheckRunId('book-source', now),
    type: 'book-source',
    status: 'running',
    trigger,
    createdAt: new Date(now).toISOString(),
    startedAt: new Date(now).toISOString(),
    finishedAt: '',
    finished: false,
    cancelled: false,
    timedOut: false,
    capReached: false,
    total: selected.length,
    checked: 0,
    passed: 0,
    suspect: 0,
    unknown: 0,
    suspectCollections: [],
    scope: normalized,
    requestCount: 0,
    requestLimit: ctx.maxRequests,
    queue: selected,
    sourceTimers: new Map(),
    hostNext: new Map(),
    controller: new AbortController(),
  };
}

async function startRun(
  ctx: BookSourceRunsContext,
  { scope = {}, trigger = 'manual' }: BookSourceStartInput = {},
): Promise<{ state: BookSourceRunState; remaining: number; limitedTo: number }> {
  if (ctx.stopping)
    throw new HttpError(409, '服务正在关闭，不能启动体检批次', { code: 'conflict' });
  const normalized = normalizeStartScope(scope);
  const now = ctx.clock();
  const { universe, entries } = assertStartable(ctx, normalized, trigger, now);
  const latest = latestMap(ctx.db);
  const selected = sortForCheck(entries, latest).slice(0, ctx.maxSources);
  const skippedResources = universe.collections
    .filter((collection) => collection.parseError)
    .map((collection) => ({ name: collection.name, reason: 'resource_parse_error' }));
  const state = buildRunState(ctx, normalized, selected, trigger, now);
  insertRunRow(
    ctx.db,
    state,
    normalized,
    normalized.resourceIds,
    universe.collections.map((collection) => collection.name).slice(0, 50),
    skippedResources,
  );
  setActive(ctx, state);
  const task = executeRun(
    { ...ctx, clearActive: (target) => clearActive(ctx, target) },
    state,
  ).catch(() => {
    clearActive(ctx, state);
  });
  ctx.pending.set(state.id, task);
  void task.then(() => {
    if (ctx.pending.get(state.id) === task) ctx.pending.delete(state.id);
  });
  return {
    state,
    remaining: Math.max(0, entries.length - selected.length),
    limitedTo: ctx.maxSources,
  };
}

function getRun(ctx: BookSourceRunsContext, id: unknown): unknown {
  const { state, row } = requireView(ctx, id);
  return bookSourceRunView(row, state);
}

function cancelRun(ctx: BookSourceRunsContext, id: unknown): { view: unknown; firstTime: boolean } {
  const { state, row } = requireView(ctx, id);
  if (state && !state.finished) {
    if (state.cancelled) return { view: bookSourceRunView(row, state), firstTime: false };
    state.cancelled = true;
    finalizeRun(ctx.db, state, ctx.clock());
    clearActive(ctx, state);
    return { view: bookSourceRunView(requireView(ctx, id).row, state), firstTime: true };
  }
  if (row.cancelled) return { view: bookSourceRunView(row, null), firstTime: false };
  const view = bookSourceRunView(row, null);
  throw new HttpError(409, '作业已结束，不能取消', {
    code: 'invalid_state_transition',
    details: { status: view.status },
  });
}

function listRuns(
  ctx: BookSourceRunsContext,
): Array<{ row: BookSourceCheckRunRow; state: BookSourceRunState | null }> {
  return (
    ctx.db
      .prepare('SELECT * FROM book_source_check_runs ORDER BY started_at DESC')
      .all() as BookSourceCheckRunRow[]
  ).map((row) => ({ row, state: ctx.activeRuns.get(row.run_id) || null }));
}

function estimateScope(
  ctx: BookSourceRunsContext,
  inputScope: { mode?: unknown; resourceIds?: unknown } = {},
): { [key: string]: unknown } {
  const normalized = normalizeScope(inputScope);
  const emptySelected = normalized.mode === 'selected' && normalized.resourceIds.length === 0;
  const universe: BookSourceUniverse = emptySelected
    ? { sources: [], resources: [], collections: [], parseErrorCount: 0, disabledResourceCount: 0 }
    : buildBookSourceUniverse(ctx.db, {
        resourceIds: normalized.mode === 'selected' ? normalized.resourceIds : null,
      });
  const entries = checkableEntries(universe);
  return {
    mode: normalized.mode,
    resourceIds: normalized.resourceIds,
    collections: universe.collections,
    total: entries.length,
    remaining: Math.max(0, entries.length - ctx.maxSources),
    limitedTo: ctx.maxSources,
    disabledSources: universe.sources.filter((entry) => entry.disabled).length,
    parseErrorCount: universe.parseErrorCount,
    rateLimit: runLimitState(ctx.db, ctx.timing, ctx.clock()),
    activeRun: activeState(ctx) ? bookSourceRunView(null, activeState(ctx)) : null,
  };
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
  ctx: BookSourceRunsContext,
  options?: { budgetMs?: number } | number,
): Promise<void> {
  if (ctx.stopping) return;
  ctx.stopping = true;
  const now = ctx.clock();
  for (const state of [...ctx.activeRuns.values()]) {
    if (!state.finished) {
      try {
        finalizeRun(ctx.db, state, now, { interrupted: true });
      } catch {
        /* DB 不可写时仍清理内存态，避免关闭挂起 */
      }
      state.status = 'failed';
      state.errorCode = 'check_run_interrupted';
    }
    clearActive(ctx, state);
  }
  await waitSettled([...ctx.pending.values()], disposeBudget(options));
}

export function createBookSourceRuns({
  db,
  probeEntry,
  notify = null,
  clock = Date.now,
  timing = DEFAULT_TIMING,
  maxSources = BOOK_SOURCE_CHECK_MAX_SOURCES,
  maxRequests = BOOK_SOURCE_CHECK_MAX_REQUESTS,
}: {
  db?: PlatformDatabase;
  probeEntry?: (
    entry: BookSourceEntry,
    options: BookSourceProbeOptions,
  ) => Promise<BookSourceCheckResult>;
  notify?: ((payload: { [key: string]: unknown }) => unknown) | null;
  clock?: () => number;
  timing?: BookSourceTiming | Readonly<BookSourceTiming>;
  maxSources?: number;
  maxRequests?: number;
} = {}): {
  start: (input?: BookSourceStartInput) => Promise<{
    state: BookSourceRunState;
    remaining: number;
    limitedTo: number;
  }>;
  get: (id: unknown) => unknown;
  cancel: (id: unknown) => { view: unknown; firstTime: boolean };
  list: () => Array<{ row: BookSourceCheckRunRow; state: BookSourceRunState | null }>;
  active: () => BookSourceRunState | null;
  estimate: (scope?: { mode?: unknown; resourceIds?: unknown }) => { [key: string]: unknown };
  dispose: (options?: { budgetMs?: number } | number) => Promise<void>;
  activeRuns: Map<string, BookSourceRunState>;
} {
  if (!db) throw new Error('书源作业需要 db');
  if (typeof probeEntry !== 'function') throw new Error('书源作业需要 probeEntry');
  const ctx: BookSourceRunsContext = {
    db,
    probeEntry,
    notify: typeof notify === 'function' ? notify : null,
    clock,
    now: clock,
    timing,
    maxSources,
    maxRequests,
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
    estimate: (scope) => estimateScope(ctx, scope),
    dispose: (options) => disposeRuns(ctx, options),
    activeRuns: ctx.activeRuns,
  };
}
