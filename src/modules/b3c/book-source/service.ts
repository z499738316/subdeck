/* 书源体检域服务：安全探测内核 + 作业 + 视图 + 导出。 */
import {
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  DEFAULT_TIMING,
  clampText,
  statusLabel,
} from './constants.js';
import {
  DEFAULT_BOOK_SOURCE_UA,
  analyzeBookSourceTarget,
  detectBookSourceChallenge,
  parseBookSourceUserAgent,
} from './challenge.js';
import { safeHost } from '../../../shared/net-guard.js';
import { createBookSourceFetch } from './fetch.js';
import { probeBookSourceEntryWithDeps } from './probe.js';
import { createBookSourceRuns } from './run.js';
import { createBookSourceViews } from './views.js';
import { createBookSourceSingle } from './single.js';
import { exportBookSourceRun } from './export.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { RunStateBase } from '../check-run-view.js';
import type { BookSourceTiming } from './constants.js';
import type { BookSourceFetchDeps, BookSourceOutcome } from './fetch.js';
import type { BookSourceCheckResult, BookSourceCheckRunRow, BookSourceCheckView } from './rows.js';
import type { BookSourceEntry } from './universe.js';
import type { BookSourceProbeOptions } from './probe.js';
import type { BookSourceRunState, BookSourceStartInput } from './run.js';
import type { BookSourceAggregatePreviewInput, BookSourceOverviewQuery } from './views.js';

type DispatchFn = (payload: { [key: string]: unknown }) => unknown;

export interface BookSourceServices {
  overview(query?: BookSourceOverviewQuery): unknown;
  detail(hash: unknown): unknown;
  estimate(scope?: { mode?: unknown; resourceIds?: unknown }): { [key: string]: unknown };
  aggregatePreview(input?: BookSourceAggregatePreviewInput): unknown;
  singleCheck(
    hash: unknown,
    options?: { now?: number },
  ): Promise<{ check: BookSourceCheckView | null; statusLabel: string }>;
  startRun(input?: BookSourceStartInput): Promise<{
    state: BookSourceRunState;
    remaining: number;
    limitedTo: number;
  }>;
  getRun(id: unknown): unknown;
  cancelRun(id: unknown): { view: unknown; firstTime: boolean };
  listRuns(): Array<{ row: BookSourceCheckRunRow; state: BookSourceRunState | null }>;
  activeRun(): BookSourceRunState | null;
  getRunRow(id: unknown): BookSourceCheckRunRow | null;
  exportRun(
    run: { run_id?: string | null },
    options?: { status?: string; state?: RunStateBase | null },
  ): { csv: string; rows: number; truncated: boolean; disposition: string };
  getRunState(id: unknown): BookSourceRunState | null;
  timing: BookSourceTiming;
  dispose(options?: { budgetMs?: number } | number): Promise<void>;
  stopActiveRuns(options?: { budgetMs?: number } | number): Promise<void>;
}

function isRetryable(result: BookSourceOutcome): boolean {
  if (!result) return false;
  if (result.incomplete || result.cancelled) return false;
  return ['dns_error', 'tls_error', 'connect_error', 'connect_timeout', 'http_5xx'].includes(
    result.reasonCode,
  );
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function readRunRow(db: PlatformDatabase, id: unknown): BookSourceCheckRunRow | null {
  return (db.prepare('SELECT * FROM book_source_check_runs WHERE run_id = ?').get(String(id)) ||
    null) as BookSourceCheckRunRow | null;
}

function buildProbeEntry({
  fetchImpl,
  assertSafeUrl,
  clock,
  getTiming,
  maxSources,
  maxRequests,
}: {
  fetchImpl: BookSourceFetchDeps['fetchImpl'];
  assertSafeUrl: BookSourceFetchDeps['assertSafeUrl'];
  clock: () => number;
  getTiming: () => BookSourceTiming;
  maxSources: number;
  maxRequests: number;
}): (entry: BookSourceEntry, options: BookSourceProbeOptions) => Promise<BookSourceCheckResult> {
  const { fetchWithRedirects } = createBookSourceFetch({
    fetchImpl,
    assertSafeUrl,
    safeHost,
    detectBookSourceChallenge,
    getTiming,
  });
  const deps = {
    safeHost,
    isRetryable,
    nowIso: () => new Date(clock()).toISOString(),
    isoFrom: (ms: number) => new Date(ms).toISOString(),
    clampText,
    statusLabel,
    analyzeBookSourceTarget,
    parseBookSourceUserAgent,
    DEFAULT_BOOK_SOURCE_UA,
    BOOK_SOURCE_CHECK_MAX_SOURCES: maxSources,
    BOOK_SOURCE_CHECK_MAX_REQUESTS: maxRequests,
    getTiming,
    fetchWithRedirects,
    sleep,
  };
  return (entry, options) => probeBookSourceEntryWithDeps(deps, entry, options);
}

export interface BookSourceServiceOptions {
  db?: PlatformDatabase;
  fetchImpl?: BookSourceFetchDeps['fetchImpl'];
  assertSafeUrl?: BookSourceFetchDeps['assertSafeUrl'];
  dispatch?: DispatchFn | null;
  clock?: () => number;
  timing?: Partial<BookSourceTiming> | null;
  maxSources?: number;
  maxRequests?: number;
}

export function createBookSourceServices({
  db,
  fetchImpl,
  assertSafeUrl,
  dispatch = null,
  clock = Date.now,
  timing: timingOverride = null,
  maxSources = BOOK_SOURCE_CHECK_MAX_SOURCES,
  maxRequests = BOOK_SOURCE_CHECK_MAX_REQUESTS,
}: BookSourceServiceOptions = {}): BookSourceServices {
  if (!db) throw new Error('书源体检服务需要 db');
  if (typeof fetchImpl !== 'function') throw new Error('书源体检服务需要 fetchImpl');
  if (typeof assertSafeUrl !== 'function') throw new Error('书源体检服务需要 assertSafeUrl');
  const timing = { ...DEFAULT_TIMING, ...(timingOverride || {}) };
  const getTiming = () => timing;
  const probeEntry = buildProbeEntry({
    fetchImpl,
    assertSafeUrl,
    clock,
    getTiming,
    maxSources,
    maxRequests,
  });
  const runs = createBookSourceRuns({
    db,
    probeEntry,
    notify: dispatch,
    clock,
    timing,
    maxSources,
    maxRequests,
  });
  const views = createBookSourceViews({ db, runs, clock, timing, maxSources });
  const single = createBookSourceSingle({ db, runs, probeEntry, clock, timing });
  const exporter = exportBookSourceRun({ db, clock });
  return {
    overview: (query) => views.overview(query),
    detail: (hash) => views.detail(hash),
    estimate: (scope) => runs.estimate(scope),
    aggregatePreview: (input) => views.aggregatePreview(input),
    singleCheck: (hash, options) => single(hash, options),
    startRun: (input) => runs.start(input),
    getRun: (id) => runs.get(id),
    cancelRun: (id) => runs.cancel(id),
    listRuns: () => runs.list(),
    activeRun: () => runs.active(),
    getRunRow: (id) => readRunRow(db, id),
    exportRun: (run, options) => exporter(run, options),
    getRunState: (id) => runs.activeRuns.get(String(id)) || null,
    timing,
    dispose: (options) => runs.dispose(options),
    stopActiveRuns: (options) => runs.dispose(options),
  };
}
