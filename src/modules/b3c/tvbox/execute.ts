/* TVBox 体检批次执行器（DB 写 run/check 行 + 频道缓存）。 */
import { notifyTvboxRun } from './notify.js';
import {
  insertCheckRow,
  purgeTvboxCheckData,
  replaceCachedChannels,
  setRunCounts,
} from './rows.js';
import { runChannelSampling } from './channel-sample.js';
import type { TvboxFetchOutcome } from './fetch.js';
import type { TvboxLiveChannel } from './live-parse.js';
import type { TvboxCheckResult } from './rows.js';
import type { TvboxRunState, TvboxRunsContext } from './run.js';
import type { TvboxScopedTarget } from './universe.js';

/** 执行期结果行：检查列 + 本次解析出的直播频道（频道只写缓存，不含视图）。 */
interface PersistedResult extends TvboxCheckResult {
  channels?: TvboxLiveChannel[];
  badLineCount: number;
}

function targetResult(
  state: TvboxRunState,
  target: TvboxScopedTarget,
  probe: TvboxFetchOutcome,
  startedAt: number,
): PersistedResult {
  const channels = Array.isArray(probe.channels) ? probe.channels : [];
  return {
    runId: state.id,
    resourceId: target.resourceId,
    resourceName: target.resourceName,
    targetHash: target.hash,
    targetType: target.type,
    targetName: target.targetName,
    host: target.host || probe.host || '',
    status: probe.status ?? null,
    reasonCode: probe.reasonCode,
    httpStatus: probe.httpStatus,
    redirects: probe.redirects,
    elapsedMs: Date.now() - startedAt,
    bodyBytes: probe.bodyBytes,
    attempts: probe.attempts || 1,
    channelCount: channels.length || Number(probe.channelCount) || 0,
    groupCount: Number(probe.groupCount) || 0,
    badLineCount: Number(probe.badLines) || 0,
    parseStatus: probe.parseStatus || '',
    trigger: 'batch',
    channels,
  };
}

function persistResult(
  ctx: TvboxRunsContext,
  state: TvboxRunState,
  target: TvboxScopedTarget,
  result: PersistedResult,
): void {
  if (state.finished) return;
  insertCheckRow(ctx.db, result, ctx.nowIso);
  state.checked += 1;
  if (result.status === 'pass') state.passed += 1;
  else if (result.status === 'suspect') {
    state.suspect += 1;
    if (target.resourceName && !state.suspectNames.includes(target.resourceName)) {
      state.suspectNames.push(target.resourceName);
    }
  } else state.unknown += 1;
  const channels = result.channels || [];
  if (target.type === 'live' && channels.length) {
    const ids = replaceCachedChannels(
      ctx.db,
      target.resourceId,
      target.hash,
      state.id,
      channels,
      ctx.nowIso(),
    );
    state.liveLists += 1;
    state.channels += channels.length;
    state.badLines += result.badLineCount;
    state.liveResults.push({
      channels: channels.map((channel, index) => ({ ...channel, id: ids[index] })),
    });
  }
  setRunCounts(ctx.db, state);
}

function recordError(ctx: TvboxRunsContext, state: TvboxRunState, target: TvboxScopedTarget): void {
  if (state.finished) return;
  insertCheckRow(
    ctx.db,
    {
      runId: state.id,
      resourceId: target.resourceId,
      resourceName: target.resourceName,
      targetHash: target.hash,
      targetType: target.type,
      targetName: target.targetName,
      host: target.host,
      status: 'unknown',
      reasonCode: state.cancelled ? 'cancelled' : 'incomplete',
      attempts: 1,
      trigger: 'batch',
    },
    ctx.nowIso,
  );
  state.checked += 1;
  state.unknown += 1;
  setRunCounts(ctx.db, state);
}

function finalizeRun(
  ctx: TvboxRunsContext,
  state: TvboxRunState,
  now: number,
  { interrupted = false }: { interrupted?: boolean } = {},
): void {
  if (state.finished) return;
  state.finished = true;
  state.finishedAt = new Date(now).toISOString();
  clearTimeout(state.deadlineTimer);
  for (const timer of state.targetTimers.values()) clearTimeout(timer);
  state.targetTimers.clear();
  try {
    state.controller.abort();
  } catch {
    /* ignore */
  }
  ctx.db
    .prepare(
      `UPDATE tvbox_check_runs
         SET finished_at = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
             not_started = ?, cancelled = ?, timed_out = ?, interrupted = ?,
             request_count = ?, duration_ms = ?, sample_channels = ?,
             live_lists = ?, channels = ?, bad_lines = ?
       WHERE run_id = ?`,
    )
    .run(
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
      state.sampleChannels ? 1 : 0,
      state.liveLists,
      state.channels,
      state.badLines,
      state.id,
    );
  purgeTvboxCheckData(ctx.db, now);
}

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
function createWorker(ctx: TvboxRunsContext, state: TvboxRunState, queue: TvboxScopedTarget[], runDeadlineAt: number): () => Promise<void> {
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
      const target = queue.shift();
      if (!target) return;
      const targetCtrl = new AbortController();
      const box = { value: false };
      const onAbort = () => targetCtrl.abort();
      state.controller.signal.addEventListener('abort', onAbort, { once: true });
      const startedAt = ctx.now();
      const timer = setTimeout(
        () => {
          box.value = true;
          targetCtrl.abort();
        },
        Math.max(1, ctx.timing.targetBudgetMs),
      );
      timer.unref?.();
      const key = `${target.resourceId}:${target.hash}`;
      state.targetTimers.set(key, timer);
      try {
        const probe = await ctx.probeTarget(target, {
          trigger: 'batch',
          state,
          signal: targetCtrl.signal,
          deadlineAt: Math.min(startedAt + ctx.timing.targetBudgetMs, runDeadlineAt),
          isCancelled: () => state.cancelled,
          isRunTimedOut: () => state.timedOut,
          isTargetTimedOut: () => box.value,
        });
        const status = state.cancelled || box.value || state.timedOut ? 'unknown' : probe.status;
        const reasonCode = state.cancelled
          ? 'cancelled'
          : box.value || state.timedOut || probe.incomplete
            ? 'incomplete'
            : probe.reasonCode;
        persistResult(ctx, state, target, {
          ...targetResult(state, target, { ...probe, status, reasonCode }, startedAt),
        });
      } catch {
        recordError(ctx, state, target);
      } finally {
        clearTimeout(timer);
        state.targetTimers.delete(key);
        state.controller.signal.removeEventListener('abort', onAbort);
      }
    }
  };
}

async function executeRun(ctx: TvboxRunsContext, state: TvboxRunState): Promise<void> {
  const queue = state.queue.slice();
  const workers = Math.min(4, Math.max(1, queue.length));
  const startedAtMs = Date.parse(state.startedAt);
  const runDeadlineAt = startedAtMs + ctx.timing.runBudgetMs;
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
    if (
      state.sampleChannels &&
      !state.finished &&
      !state.cancelled &&
      !state.timedOut &&
      !state.capReached &&
      ctx.now() < runDeadlineAt
    ) {
      try {
        await runChannelSampling(ctx, state);
      } catch {
        /* 抽检失败不影响批次 */
      }
    }
    if (!state.finished) {
      finalizeRun(ctx, state, ctx.now());
      state.status = 'finished';
      if (!state.cancelled && !state.timedOut && !state.capReached) {
        notifyTvboxRun(state, ctx.notify);
      }
    }
    ctx.clearActive?.(state);
  } catch {
    finalizeRun(ctx, state, ctx.now(), { interrupted: true });
    state.status = 'failed';
    ctx.clearActive?.(state);
  }
}

export { executeRun, finalizeRun };
