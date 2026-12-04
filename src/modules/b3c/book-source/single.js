/* 书源单条同步复检（01 §5.3）：同 hash 冷却 + in-flight 占位，超时仍 200 unknown。 */
import { HttpError } from '../../../infra/errors.js';
import { statusLabel } from './constants.js';
import { buildBookSourceUniverse } from './universe.js';
import { insertCheckRow, purgeBookSourceCheckData, rowToCheck, singleLimitState } from './rows.js';

function findEntry(db, hash) {
  const universe = buildBookSourceUniverse(db, {
    resourceIds: null,
    includeDisabledResources: true,
  });
  return universe.sources.find((candidate) => candidate.hash === String(hash)) || null;
}

function assertCheckable({ db, runs, timing }, entry, now) {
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

async function probeSingle(deps, entry, now, sourceTimedOutRef) {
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

export function createBookSourceSingle(deps) {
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
        .get();
      return { check: rowToCheck(row), statusLabel: statusLabel(result.status) };
    } finally {
      inFlight.delete(entry.hash);
    }
  };
}
