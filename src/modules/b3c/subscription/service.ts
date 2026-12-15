/* 订阅体检域服务：目录 + 进程内作业 + 只读视图，全部按 app 实例构造。 */
import { createSubscriptionDirectory } from './directory.js';
import { createSubscriptionProbe } from './probe.js';
import { createSubscriptionRuns } from './run.js';
import { createSubscriptionViews } from './views.js';
import { subscriptionRunView } from '../check-run-view.js';
import { ERROR_KIND_LABELS, STATUS_LABELS } from './helpers.js';
import { recentOkRows, rowToCheck } from './rows.js';
import { readCheckSettings } from '../settings.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { SubstoreClientLike } from './directory.js';
import type { SubscriptionProbeDeps } from './probe.js';
import type { SubscriptionCheckRow } from './rows.js';
import type { SubscriptionRunState } from './run.js';

type DispatchFn = (payload: { [key: string]: unknown }) => unknown;

export interface SubscriptionServices {
  overview(query?: { status?: string; q?: unknown; page?: unknown; pageSize?: unknown }): unknown;
  detail(id: unknown): unknown;
  startRun(input?: {
    scope?: { mode?: unknown; subscriptionIds?: unknown };
  }): Promise<SubscriptionRunState>;
  getRun(id: unknown): unknown;
  cancelRun(id: unknown): { state: SubscriptionRunState; firstTime: boolean };
  listRuns(): SubscriptionRunState[];
  activeRun(): SubscriptionRunState | null;
  dispose(options?: { budgetMs?: number } | number): Promise<void>;
  stopActiveRuns(options?: { budgetMs?: number } | number): Promise<void>;
}

function subscriptionRowDeps(db: PlatformDatabase) {
  return {
    rowToCheck: (row: SubscriptionCheckRow | null) =>
      rowToCheck(
        row,
        (status) => STATUS_LABELS[status] || '未知',
        (kind) => ERROR_KIND_LABELS[kind] || '',
      ),
    recentOkRows: (name: string, limit?: number) => recentOkRows(db, name, limit),
  };
}

export function createSubscriptionServices({
  db,
  substore = null,
  fetchImpl,
  assertSafeUrl,
  dispatch = null,
  clock = Date.now,
  probeTimeoutMs = 10_000,
  runBudgetMs,
  runTtlMs,
  reconcilePending = null,
}: {
  db?: PlatformDatabase;
  substore?: SubstoreClientLike | null;
  fetchImpl?: SubscriptionProbeDeps['fetchImpl'];
  assertSafeUrl?: SubscriptionProbeDeps['assertSafeUrl'];
  dispatch?: DispatchFn | null;
  clock?: () => number;
  probeTimeoutMs?: number;
  runBudgetMs?: number;
  runTtlMs?: number;
  reconcilePending?: (() => Promise<unknown> | unknown) | null;
} = {}): SubscriptionServices {
  if (!db) throw new Error('订阅体检服务需要 db');
  const directory = createSubscriptionDirectory({ db, substore, reconcilePending, clock });
  const probe = createSubscriptionProbe({ fetchImpl, assertSafeUrl, timeoutMs: probeTimeoutMs });
  const runs = createSubscriptionRuns({
    db,
    directory,
    probe,
    notify: dispatch,
    clock,
    runBudgetMs,
    runTtlMs,
  });
  const views = createSubscriptionViews({
    db,
    directory,
    runs,
    readSettings: () => readCheckSettings(db),
    rowDeps: subscriptionRowDeps(db),
    clock,
  });
  return {
    overview: (query) => views.overview(query),
    detail: (id) => views.detail(id),
    startRun: (input) => runs.start(input),
    getRun: (id) => subscriptionRunView(runs.get(id)),
    cancelRun: (id) => runs.cancel(id),
    listRuns: () => runs.list(),
    activeRun: () => runs.active(),
    dispose: (options) => runs.dispose(options),
    stopActiveRuns: (options) => runs.dispose(options),
  };
}
