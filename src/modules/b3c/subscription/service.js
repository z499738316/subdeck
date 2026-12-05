/* 订阅体检域服务：目录 + 进程内作业 + 只读视图，全部按 app 实例构造。 */
import { createSubscriptionDirectory } from './directory.js';
import { createSubscriptionProbe } from './probe.js';
import { createSubscriptionRuns } from './run.js';
import { createSubscriptionViews } from './views.js';
import { subscriptionRunView } from '../check-run-view.js';
import { ERROR_KIND_LABELS, STATUS_LABELS } from './helpers.js';
import { recentOkRows, rowToCheck } from './rows.js';
import { readCheckSettings } from '../settings.js';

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
} = {}) {
  if (!db) throw new Error('订阅体检服务需要 db');
  const directory = createSubscriptionDirectory({ db, substore });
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
  const rowDeps = {
    rowToCheck: (row) =>
      rowToCheck(
        row,
        (status) => STATUS_LABELS[status] || '未知',
        (kind) => ERROR_KIND_LABELS[kind] || '',
      ),
    recentOkRows: (name, limit) => recentOkRows(db, name, limit),
  };
  const views = createSubscriptionViews({
    db,
    directory,
    runs,
    readSettings: () => readCheckSettings(db),
    rowDeps,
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
  };
}
