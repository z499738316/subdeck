/* 书源单条同步复检（01 §5.3）：同 hash 冷却 + in-flight 占位，超时仍 200 unknown。 */
import { HttpError } from '../../../infra/errors.js';
import { statusLabel } from './constants.js';
import { buildBookSourceUniverse } from './universe.js';
import { insertCheckRow, purgeBookSourceCheckData, rowToCheck, singleLimitState } from './rows.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { BookSourceTiming } from './constants.js';
import type { BookSourceCheckResult, BookSourceCheckRow, BookSourceCheckView } from './rows.js';
import type { BookSourceEntry } from './universe.js';
import type { BookSourceProbeOptions } from './probe.js';
import type { BookSourceRunState } from './run.js';

interface BookSourceSingleDeps {
  db: PlatformDatabase;
  runs: { active(): BookSourceRunState | null };
  probeEntry(
    entry: BookSourceEntry,
    options: BookSourceProbeOptions,
  ): Promise<BookSourceCheckResult>;
  clock(): number;
  timing: BookSourceTiming;
}

function findEntry(db: PlatformDatabase, hash: unknown): BookSourceEntry | null {
  const universe = buildBookSourceUniverse(db, {
    resourceIds: null,
    includeDisabledResources: true,
  });
  return universe.sources.find((candidate) => candidate.hash === String(hash)) || null;
}

function assertCheckable(
  { db, runs, timing }: BookSourceSingleDeps,
  entry: BookSourceEntry,
  now: number,
): void {
  const active = runs.active();
  if (active && !active.finished) {
    throw new HttpError(409, '体检批次进行中，请稍后再试', {
      code: 'check_run_active',
      details: { activeRunId: active.id },
    });
  }
  if (entry.disabled) {
    throw new HttpError(409, '该书源停用，不参与体检', {
      code: 'conflict',
      details: { reason: 'source_disabled' },
    });
  }
  const limit = singleLimitState(db, timing, entry.hash, now);
  if (limit.limited) {
    throw new HttpError(429, '同一书源 5 分钟内只能复检一次', {
      code: 'rate_limited',
      retryAfterSeconds: limit.retryAfterSeconds,
      details: { nextAllowedAt: limit.nextAllowedAt },
    });
  }
}

async function probeSingle(
  deps: BookSourceSingleDeps,
  entry: BookSourceEntry,
  now: number,
  sourceTimedOutRef: { value: boolean },
): Promise<BookSourceCheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => {
      sourceTimedOutRef.value = true;
      controller.abort();
    },
    Math.max(1, deps.timing.sourceBudgetMs),
  );
  timer.unref?.();
  try {
    const result = await deps.probeEntry(entry, {
      trigger: 'single',
      signal: controller.signal,
      deadlineAt: now + deps.timing.sourceBudgetMs,
      probeState: { requestCount: 0, requestLimit: 4, hostNext: new Map(), capReached: false },
      isCancelled: () => false,
      isRunTimedOut: () => false,
      isSourceTimedOut: () => sourceTimedOutRef.value,
    });
    if (sourceTimedOutRef.value) {
      result.status = 'unknown';
      result.reasonCode = 'incomplete';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export function createBookSourceSingle(
  deps: BookSourceSingleDeps,
): (
  hash: unknown,
  options?: { now?: number },
) => Promise<{ check: BookSourceCheckView | null; statusLabel: string }> {
  const inFlight = new Set();
  return async function singleCheck(hash, { now = deps.clock() } = {}) {
    const entry = findEntry(deps.db, hash);
    if (!entry) throw new HttpError(404, '书源不存在或已从合集移除', { code: 'not_found' });
    assertCheckable(deps, entry, now);
    if (inFlight.has(entry.hash)) {
      throw new HttpError(429, '同一书源正在复检，请稍后再试', {
        code: 'rate_limited',
        retryAfterSeconds: 1,
        details: { nextAllowedAt: new Date(now + 1000).toISOString() },
      });
    }
    inFlight.add(entry.hash);
    try {
      const timedOut = { value: false };
      const result = await probeSingle(deps, entry, now, timedOut);
      insertCheckRow(deps.db, result, { now: deps.clock() });
      purgeBookSourceCheckData(deps.db, deps.clock());
      const row = deps.db
        .prepare('SELECT * FROM book_source_checks WHERE id = last_insert_rowid()')
        .get() as BookSourceCheckRow | undefined;
      return { check: rowToCheck(row), statusLabel: statusLabel(result.status) };
    } finally {
      inFlight.delete(entry.hash);
    }
  };
}
