/*
 * 书源体检 run 域批次执行（S4-17 自 src/book-source-checks.js 原样移出，
 * executeRun/worker 按原顺序分段，控制流/异常分支/finally 清理顺序未重排）。
 *
 * 单例与接线：activeRuns/activeRunId 经 ./state.js 访问器读写（唯一实例）；
 * timing（runBudgetMs/sourceBudgetMs）经 deps.getTiming() 活引用读取；
 * insertCheckRow/purgeBookSourceCheckData/LOG_MODULE/checkLogger 由根门面注入。
 * notifyCompletedRun 默认 dispatch = dispatchEvent（真实通知派发入口，生产不变）。
 */
import { db } from '../../../db.js';
import { dispatchEvent } from '../../../notifications.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { activeRuns, clearActiveRunId } from './state.js';
import { finalizeSourceTimeoutWithDeps, probeBookSourceEntryWithDeps } from './probe.js';

function setRunCounts(state) {
  db.prepare(
    `UPDATE book_source_check_runs
     SET checked = ?, passed = ?, suspect = ?, unknown = ?, not_started = ?,
         request_count = ?
     WHERE run_id = ?`,
  ).run(
    state.checked,
    state.passed,
    state.suspect,
    state.unknown,
    Math.max(0, state.total - state.checked),
    state.requestCount,
    state.runId,
  );
}

function insertRunRow(state, run) {
  db.prepare(
    `INSERT INTO book_source_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out,
       interrupted, request_count, duration_ms, skipped_resources, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, ?, ?)`,
  ).run(
    state.runId,
    state.trigger,
    run.scopeMode,
    JSON.stringify(run.resourceIds || []),
    JSON.stringify(run.scopeNames || []),
    state.startedAt,
    state.total,
    state.total,
    JSON.stringify(run.skippedResources || []),
    state.startedAt,
  );
}

function finalizeRun(deps, state, startedAtMs) {
  clearTimeout(state.deadlineTimer);
  for (const timer of state.sourceTimers.values()) clearTimeout(timer);
  state.sourceTimers.clear();
  if (state.finished) return;
  state.finished = true;
  state.finishedAt = deps.nowIso();
  state.notStarted = Math.max(0, state.total - state.checked);
  const duration = Date.now() - startedAtMs;
  db.prepare(
    `UPDATE book_source_check_runs
     SET finished_at = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
         not_started = ?, cancelled = ?, timed_out = ?, interrupted = 0,
         request_count = ?, duration_ms = ?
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
    duration,
    state.runId,
  );
  deps.purgeBookSourceCheckData();
  clearActiveRunId(state.runId);
  activeRuns.delete(state.runId);
}

async function executeRunWithDeps(deps, state) {
  const queue = state.queue.slice();
  const workers = Math.min(4, Math.max(1, queue.length));
  const startedAtMs = Date.parse(state.startedAt);
  // 批次预算与单条探测预算可能同时到期；用绝对时间判定是否属于批次超时，
  // 避免单条超时先触发后 finalize 把 deadlineTimer 清掉，导致批次未标记超时。
  const runDeadlineAt = startedAtMs + deps.getTiming().runBudgetMs;
  state.runDeadlineAt = runDeadlineAt;

  const finalize = () => finalizeRun(deps, state, startedAtMs);

  state.deadlineTimer = setTimeout(
    () => {
      if (state.finished) return;
      state.timedOut = true;
      state.controller.abort();
    },
    Math.max(0, runDeadlineAt - Date.now()),
  );
  state.deadlineTimer.unref?.();

  const worker = () => runWorker(deps, state, queue, startedAtMs);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  finalize();
  if (!state.cancelled && !state.timedOut && !state.capReached && !state.notStarted) {
    notifyCompletedRunWithDeps(deps, state);
  }
}

function recordWorkerResult(deps, state, entry, result) {
  deps.insertCheckRow(result);
  state.checked += 1;
  if (result.status === 'pass') state.passed += 1;
  else if (result.status === 'suspect') state.suspect += 1;
  else state.unknown += 1;
  if (result.status === 'suspect') {
    for (const collection of entry.collections) {
      if (!state.suspectCollections.includes(collection.name)) {
        state.suspectCollections.push(collection.name);
      }
    }
  }
  setRunCounts(state);
}

function recordWorkerFailure(deps, state, entry, stage, sourceStart, err) {
  const result = finalizeSourceTimeoutWithDeps(
    deps,
    entry,
    stage,
    Date.now() - sourceStart,
    state.trigger === 'auto' ? 'auto' : 'batch',
    { runId: state.runId, cancelled: state.cancelled },
  );
  result.reasonCode = state.cancelled ? 'cancelled' : 'incomplete';
  deps.insertCheckRow(result);
  state.checked += 1;
  state.unknown += 1;
  setRunCounts(state);
  if (state.exceptionCount === 0) {
    moduleLogger(deps.LOG_MODULE, state.logger).warn('书源体检单条探测异常', {
      runId: state.runId,
      error: errText(err, { stripControl: true }),
    });
  }
  state.exceptionCount += 1;
}

async function runWorker(deps, state, queue, startedAtMs) {
  while (queue.length) {
    if (state.finished) return;
    if (state.cancelled || state.timedOut || state.capReached) {
      state.notStarted += queue.length;
      queue.length = 0;
      return;
    }
    const entry = queue.shift();
    if (!entry) return;

    const sourceCtrl = new AbortController();
    let sourceTimedOut = false;
    let stage = 'l1';
    const onGlobalAbort = () => sourceCtrl.abort();
    state.controller.signal.addEventListener('abort', onGlobalAbort, { once: true });
    const sourceStart = Date.now();
    const sourceTimer = setTimeout(
      () => {
        sourceTimedOut = true;
        sourceCtrl.abort();
      },
      Math.max(1, deps.getTiming().sourceBudgetMs),
    );
    sourceTimer.unref?.();
    state.sourceTimers.set(entry.hash, sourceTimer);

    try {
      const result = await probeBookSourceEntryWithDeps(deps, entry, {
        trigger: state.trigger === 'auto' ? 'auto' : 'batch',
        runState: state,
        runId: state.runId,
        signal: sourceCtrl.signal,
        deadlineAt: Math.min(
          sourceStart + deps.getTiming().sourceBudgetMs,
          startedAtMs + deps.getTiming().runBudgetMs,
        ),
        probeState: state,
        isCancelled: () => state.cancelled,
        isRunTimedOut: () => state.timedOut,
        isSourceTimedOut: () => sourceTimedOut,
      });
      if (state.cancelled || sourceTimedOut || state.timedOut) {
        result.status = 'unknown';
        result.reasonCode = state.cancelled ? 'cancelled' : 'incomplete';
      }
      recordWorkerResult(deps, state, entry, result);
    } catch (err) {
      recordWorkerFailure(deps, state, entry, stage, sourceStart, err);
    } finally {
      clearTimeout(sourceTimer);
      state.sourceTimers.delete(entry.hash);
      state.controller.signal.removeEventListener('abort', onGlobalAbort);
    }
  }
}

export function shouldNotifyBookSourceRun({ passed = 0, suspect = 0 } = {}) {
  const resolved = Number(passed) + Number(suspect);
  if (resolved < 5) return false;
  return Number(suspect) / resolved >= 0.3;
}

export function buildBookSourceNotificationWithDeps(
  deps,
  { checked, passed, suspect, collectionNames = [] },
) {
  const resolved = Number(passed) + Number(suspect);
  const percent = resolved ? Math.round((Number(suspect) / resolved) * 100) : 0;
  const names = collectionNames
    .filter(Boolean)
    .slice(0, 3)
    .map((name) => deps.clampText(String(name).replace(/[\u0000-\u001f\u007f]+/g, ' '), 60)); // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，连续控制字符合并为单空格
  return {
    title: '书源大面积失效',
    message: [
      `本次体检 ${Number(checked) || 0} 条，通过 ${Number(passed) || 0} 条，疑似失效 ${Number(suspect) || 0} 条（${percent}%）。`,
      names.length ? `受影响合集：${names.join('、')}。` : '',
      '请到「书源体检」看板查看。通过只代表网络可达，不代表内容可用。',
    ]
      .filter(Boolean)
      .join(''),
    eventType: 'book_source_check_failed',
    eventKey: 'book_source_check',
    objectName: '书源体检',
  };
}

export function notifyCompletedRunWithDeps(
  deps,
  state,
  { dispatch = dispatchEvent, logger = state.logger || deps.checkLogger } = {},
) {
  try {
    if (!shouldNotifyBookSourceRun(state)) return;
    dispatch(
      buildBookSourceNotificationWithDeps(deps, {
        ...state,
        collectionNames: state.suspectCollections,
      }),
    );
  } catch (err) {
    moduleLogger(deps.LOG_MODULE, logger).warn('书源体检通知派发失败', {
      runId: state.runId,
      checked: Number(state.checked) || 0,
      suspect: Number(state.suspect) || 0,
      error: errText(err, { stripControl: true }),
    });
  }
}

export { executeRunWithDeps, insertRunRow };
