/* S4-22 C2：批次执行主体（ER0-ER5 分段，求值/异常/finally 顺序与 base 一致）。 */
import { db } from '../../../db.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { insertCheckRow, replaceCachedChannels, setRunCounts } from './rows.js';
import { runChannelSampling } from './channel-sample.js';
import { notifyCompletedRun } from './notify.js';
import { activeRuns, activeRunState } from './state.js';

// ER1：finalize（清 timer → 幂等门 → UPDATE → purge → 先清 activeRunId 再 delete）。
function finalizeRun(state, startedAtMs, deps) {
  clearTimeout(state.deadlineTimer);
  for (const timer of state.targetTimers.values()) clearTimeout(timer);
  state.targetTimers.clear();
  if (state.finished) return;
  state.finished = true;
  state.finishedAt = deps.nowIso();
  state.notStarted = Math.max(0, state.total - state.checked);
  db.prepare(
    `UPDATE tvbox_check_runs
       SET finished_at = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
           not_started = ?, cancelled = ?, timed_out = ?, interrupted = 0,
           request_count = ?, duration_ms = ?, sample_channels = ?,
           live_lists = ?, channels = ?, bad_lines = ?
       WHERE run_id = ?`,
  ).run(
    state.finishedAt,
    state.checked,
    state.passed,
    state.suspect,
    state.unknown,
    state.notStarted,
    state.cancelled ? 1 : 0,
    state.timedOut ? 1 : 0,
    state.requestCount,
    Math.max(0, Date.now() - startedAtMs),
    state.sampleChannels ? 1 : 0,
    state.liveLists,
    state.channels,
    state.badLines,
    state.runId,
  );
  deps.purgeTvboxCheckData();
  if (activeRunState.id === state.runId) activeRunState.id = '';
  activeRuns.delete(state.runId);
}

// ER3a：探测单目标并覆盖结果（cancelled/targetTimedOut/timedOut → unknown + cancelled/incomplete）。
async function deriveTargetOutcome(
  state,
  target,
  targetCtrl,
  targetStart,
  targetTimedOutBox,
  deps,
  runDeadlineAt,
) {
  const probe = await deps.probeTvboxTarget(target, {
    trigger: state.trigger === 'auto' ? 'auto' : 'batch',
    state,
    signal: targetCtrl.signal,
    deadlineAt: Math.min(targetStart + deps.getTiming().targetBudgetMs, runDeadlineAt),
    isCancelled: () => state.cancelled,
    isRunTimedOut: () => state.timedOut,
    isTargetTimedOut: () => targetTimedOutBox.value,
  });
  const status =
    state.cancelled || targetTimedOutBox.value || state.timedOut ? 'unknown' : probe.status;
  const reasonCode = state.cancelled
    ? 'cancelled'
    : targetTimedOutBox.value || state.timedOut || probe.incomplete
      ? 'incomplete'
      : probe.reasonCode;
  return { probe, status, reasonCode };
}

// ER3b：落库 + 计数 + live 缓存（result 键序与 setRunCounts 时机冻结）。
function persistTargetOutcome(state, target, outcome, targetStart, deps) {
  const { probe, status, reasonCode } = outcome;
  const channels = Array.isArray(probe.channels) ? probe.channels : [];
  const result = {
    runId: state.runId,
    resourceId: target.resourceId,
    resourceName: target.resourceName,
    targetHash: target.hash,
    targetType: target.type,
    targetName: target.targetName,
    host: target.host || probe.host || '',
    status,
    reasonCode,
    httpStatus: probe.httpStatus,
    redirects: probe.redirects,
    elapsedMs: Date.now() - targetStart,
    bodyBytes: probe.bodyBytes,
    attempts: probe.attempts || 1,
    channelCount: channels.length || Number(probe.channelCount) || 0,
    groupCount: Number(probe.groupCount) || 0,
    badLineCount: Number(probe.badLines) || 0,
    parseStatus: probe.parseStatus || '',
    trigger: state.trigger === 'auto' ? 'auto' : 'batch',
  };
  insertCheckRow(result, deps.nowIso);
  state.checked += 1;
  if (status === 'pass') state.passed += 1;
  else if (status === 'suspect') state.suspect += 1;
  else state.unknown += 1;
  if (status === 'suspect' && !state.suspectNames.includes(target.resourceName)) {
    state.suspectNames.push(target.resourceName);
  }
  if (target.type === 'live' && channels.length) {
    const checkedAt = result.checkedAt || deps.nowIso();
    const ids = replaceCachedChannels(
      target.resourceId,
      target.hash,
      state.runId,
      channels,
      checkedAt,
      deps,
    );
    state.liveLists += 1;
    state.channels += channels.length;
    state.badLines += result.badLineCount;
    state.liveResults.push({
      channels: channels.map((channel, index) => ({
        ...channel,
        id: ids[index],
      })),
    });
  }
  setRunCounts(state);
}

// ER4：单目标异常兜底（10 字段、attempts=1、首条 warn 脱敏）。
function recordTargetError(state, target, err, deps) {
  const result = {
    runId: state.runId,
    resourceId: target.resourceId,
    resourceName: target.resourceName,
    targetHash: target.hash,
    targetType: target.type,
    targetName: target.targetName,
    host: target.host,
    status: 'unknown',
    reasonCode: state.cancelled ? 'cancelled' : 'incomplete',
    attempts: 1,
    trigger: state.trigger === 'auto' ? 'auto' : 'batch',
  };
  insertCheckRow(result, deps.nowIso);
  state.checked += 1;
  state.unknown += 1;
  setRunCounts(state);
  if (state.exceptionCount === 0) {
    moduleLogger(deps.LOG_MODULE, state.logger).warn('TVBox 体检单目标探测异常', {
      runId: state.runId,
      resourceId: target.resourceId,
      error: errText(err, { stripControl: true }),
    });
  }
  state.exceptionCount += 1;
}

// ER2：worker 循环（targetTimer unref + targetTimers 登记在 try 之前）。
function createRunWorker(state, queue, runDeadlineAt, deps) {
  return async () => {
    while (queue.length) {
      if (state.finished) return;
      if (state.cancelled || state.timedOut || state.capReached) {
        state.notStarted += queue.length;
        queue.length = 0;
        return;
      }
      const target = queue.shift();
      if (!target) return;

      const targetCtrl = new AbortController();
      const targetTimedOutBox = { value: false };
      const onGlobalAbort = () => targetCtrl.abort();
      state.controller.signal.addEventListener('abort', onGlobalAbort, { once: true });
      const targetStart = Date.now();
      const targetTimer = setTimeout(
        () => {
          targetTimedOutBox.value = true;
          targetCtrl.abort();
        },
        Math.max(1, deps.getTiming().targetBudgetMs),
      );
      targetTimer.unref?.();
      const targetKey = `${target.resourceId}:${target.hash}`;
      state.targetTimers.set(targetKey, targetTimer);

      try {
        const outcome = await deriveTargetOutcome(
          state,
          target,
          targetCtrl,
          targetStart,
          targetTimedOutBox,
          deps,
          runDeadlineAt,
        );
        persistTargetOutcome(state, target, outcome, targetStart, deps);
      } catch (err) {
        recordTargetError(state, target, err, deps);
      } finally {
        clearTimeout(targetTimer);
        state.targetTimers.delete(targetKey);
        state.controller.signal.removeEventListener('abort', onGlobalAbort);
      }
    }
  };
}

// ER5：频道抽检门（五条件；失败仅 warn，不影响批次）。
async function maybeSampleChannels(state, runDeadlineAt, deps) {
  if (
    state.sampleChannels &&
    !state.cancelled &&
    !state.timedOut &&
    !state.capReached &&
    !state.notStarted &&
    Date.now() < runDeadlineAt
  ) {
    try {
      await runChannelSampling(state, deps);
    } catch (err) {
      moduleLogger(deps.LOG_MODULE, state.logger).warn('TVBox 频道抽检失败', {
        runId: state.runId,
        error: errText(err, { stripControl: true }),
      });
    }
  }
}

export async function executeRunWithDeps(deps, state) {
  const queue = state.queue.slice();
  const workers = Math.min(4, Math.max(1, queue.length));
  const startedAtMs = Date.parse(state.startedAt);
  const runDeadlineAt = startedAtMs + deps.getTiming().runBudgetMs;
  state.runDeadlineAt = runDeadlineAt;

  state.deadlineTimer = setTimeout(
    () => {
      if (state.finished) return;
      state.timedOut = true;
      state.controller.abort();
    },
    Math.max(0, runDeadlineAt - Date.now()),
  );
  state.deadlineTimer.unref?.();

  const worker = createRunWorker(state, queue, runDeadlineAt, deps);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  await maybeSampleChannels(state, runDeadlineAt, deps);
  finalizeRun(state, startedAtMs, deps);
  if (!state.cancelled && !state.timedOut && !state.capReached && !state.notStarted) {
    notifyCompletedRun(state, {}, deps);
  }
}
