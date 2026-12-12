/* 书源体检批次执行器（DB 写 run/check 行；取消/超时冻结计数）。 */
import { notifyBookSourceRun } from './notify.js';
import { insertCheckRow, purgeBookSourceCheckData } from './rows.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { BookSourceTiming } from './constants.js';
import type { BookSourceCheckResult } from './rows.js';
import type { BookSourceEntry } from './universe.js';
import type { BookSourceProbeOptions } from './probe.js';
import type { BookSourceRunState } from './run.js';

export interface BookSourceExecuteContext {
  db: PlatformDatabase;
  probeEntry(
    entry: BookSourceEntry,
    options: BookSourceProbeOptions,
  ): Promise<BookSourceCheckResult>;
  notify: ((payload: { [key: string]: unknown }) => unknown) | null;
  clock(): number;
  now(): number;
  timing: BookSourceTiming;
  runDeadlineAt?: number;
  clearActive?(state: BookSourceRunState): void;
}

function insertRunRow(
  db: PlatformDatabase,
  state: BookSourceRunState,
  scope: { mode: string; resourceIds: number[] },
  resourceIds: number[],
  scopeNames: string[],
  skippedResources: Array<{ name: string; reason: string }>,
): void {
  db.prepare(
    `INSERT INTO book_source_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out,
       interrupted, request_count, duration_ms, skipped_resources, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, ?, ?)`,
  ).run(
    state.id,
    state.trigger,
    scope.mode,
    JSON.stringify(resourceIds),
    JSON.stringify(scopeNames),
    state.startedAt,
    state.total,
    state.total,
    JSON.stringify(skippedResources),
    state.createdAt,
  );
}

function updateCounts(db: PlatformDatabase, state: BookSourceRunState): void {
  if (state.finished) return;
  db.prepare(
    `UPDATE book_source_check_runs
       SET checked = ?, passed = ?, suspect = ?, unknown = ?, not_started = ?, request_count = ?
     WHERE run_id = ?`,
  ).run(
    state.checked,
    state.passed,
    state.suspect,
    state.unknown,
    Math.max(0, state.total - state.checked),
    state.requestCount,
    state.id,
  );
}

function finalizeRun(
  db: PlatformDatabase,
  state: BookSourceRunState,
  now: number,
  { interrupted = false }: { interrupted?: boolean } = {},
): void {
  if (state.finished) return;
  state.finished = true;
  state.finishedAt = new Date(now).toISOString();
  clearTimeout(state.deadlineTimer);
  for (const timer of state.sourceTimers.values()) clearTimeout(timer);
  state.sourceTimers.clear();
  try {
    state.controller.abort();
  } catch {
    /* ignore */
  }
  db.prepare(
    `UPDATE book_source_check_runs
       SET finished_at = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
           not_started = ?, cancelled = ?, timed_out = ?, interrupted = ?,
           request_count = ?, duration_ms = ?
     WHERE run_id = ?`,
  ).run(
    state.finishedAt,
    state.checked,
    state.passed,
    state.suspect,
    state.unknown,
    Math.max(0, state.total - state.checked),
    state.cancelled ? 1 : 0,
    state.timedOut ? 1 : 0,
    interrupted ? 1 : 0,
    state.requestCount,
    Math.max(0, now - Date.parse(state.startedAt)),
    state.id,
  );
  purgeBookSourceCheckData(db, now);
  state.active = false;
}

function recordResult(
  db: PlatformDatabase,
  state: BookSourceRunState,
  entry: BookSourceEntry,
  result: BookSourceCheckResult,
): void {
  if (state.finished) return;
  insertCheckRow(db, result);
  state.checked += 1;
  if (result.status === 'pass') state.passed += 1;
  else if (result.status === 'suspect') {
    state.suspect += 1;
    for (const collection of entry.collections || []) {
      if (collection?.name && !state.suspectCollections.includes(collection.name)) {
        state.suspectCollections.push(collection.name);
      }
    }
  } else state.unknown += 1;
  updateCounts(db, state);
}

function recordFailure(
  db: PlatformDatabase,
  state: BookSourceRunState,
  entry: BookSourceEntry,
): void {
  if (state.finished) return;
  insertCheckRow(db, {
    runId: state.id,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    status: 'unknown',
    reasonCode: state.cancelled ? 'cancelled' : 'incomplete',
    stage: 'l1',
    probeLevel: 'site',
    host: entry.host,
    trigger: 'batch',
  });
  state.checked += 1;
  state.unknown += 1;
  updateCounts(db, state);
}

function createWorker(
  ctx: BookSourceExecuteContext,
  state: BookSourceRunState,
  queue: BookSourceEntry[],
  runDeadlineAt: number,
): () => Promise<void> {
  return async () => {
    while (queue.length) {
      if (state.finished) return;
      if (state.cancelled || state.timedOut || state.capReached) {
        queue.length = 0;
        return;
      }
      if (ctx.now() >= runDeadlineAt) {
        state.timedOut = true;
        return;
      }
      const entry = queue.shift();
      if (!entry) return;
      const sourceCtrl = new AbortController();
      const box = { timedOut: false };
      const onAbort = () => sourceCtrl.abort();
      state.controller.signal.addEventListener('abort', onAbort, { once: true });
      const sourceStart = ctx.now();
      const timer = setTimeout(
        () => {
          box.timedOut = true;
          sourceCtrl.abort();
        },
        Math.max(1, ctx.timing.sourceBudgetMs),
      );
      timer.unref?.();
      state.sourceTimers.set(entry.hash, timer);
      try {
        const result = await ctx.probeEntry(entry, {
          trigger: 'batch',
          runId: state.id,
          signal: sourceCtrl.signal,
          deadlineAt: Math.min(sourceStart + ctx.timing.sourceBudgetMs, runDeadlineAt),
          probeState: state,
          isCancelled: () => state.cancelled,
          isRunTimedOut: () => state.timedOut,
          isSourceTimedOut: () => box.timedOut,
        });
        if (state.cancelled || box.timedOut || state.timedOut) {
          result.status = 'unknown';
          result.reasonCode = state.cancelled ? 'cancelled' : 'incomplete';
        }
        recordResult(ctx.db, state, entry, result);
      } catch {
        recordFailure(ctx.db, state, entry);
      } finally {
        clearTimeout(timer);
        state.sourceTimers.delete(entry.hash);
        state.controller.signal.removeEventListener('abort', onAbort);
      }
    }
  };
}

async function executeRun(ctx: BookSourceExecuteContext, state: BookSourceRunState): Promise<void> {
  const queue = state.queue.slice();
  const workers = Math.min(4, Math.max(1, queue.length));
  const startedAtMs = Date.parse(state.startedAt);
  const runDeadlineAt = startedAtMs + ctx.timing.runBudgetMs;
  ctx.runDeadlineAt = runDeadlineAt;
  state.runDeadlineAt = runDeadlineAt;
  state.deadlineTimer = setTimeout(
    () => {
      if (state.finished) return;
      state.timedOut = true;
      state.controller.abort();
    },
    Math.max(0, runDeadlineAt - ctx.now()),
  );
  state.deadlineTimer.unref?.();
  try {
    await Promise.all(
      Array.from({ length: workers }, () => createWorker(ctx, state, queue, runDeadlineAt)()),
    );
    if (!state.finished) {
      finalizeRun(ctx.db, state, ctx.now());
      state.status = 'finished';
      if (!state.cancelled && !state.timedOut && !state.capReached) {
        notifyBookSourceRun(state, ctx.notify);
      }
    }
    ctx.clearActive?.(state);
  } catch {
    finalizeRun(ctx.db, state, ctx.now(), { interrupted: true });
    state.status = 'failed';
    state.errorCode = 'check_run_interrupted';
    ctx.clearActive?.(state);
  }
}

export { executeRun, finalizeRun, insertRunRow };
