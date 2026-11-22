/* S4-22 C2：发起批次（SR0 主干 + SR1 buildRunState + SR2 markRunCrashed，语义零改动）。 */
import { HttpError } from '../../../errors.js';
import { db } from '../../../db.js';
import { randomToken } from '../../../infra/crypto.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { insertRunRow } from './rows.js';
import { activeRuns, activeRunState, getActiveRunState } from './state.js';

// SR1：构造批次可变状态（键序冻结）。
function buildRunState(universe, trigger, logger, sampleChannels, nowIso, deps) {
  return {
    runId: `${Date.now().toString(36)}-${randomToken(4)}`,
    trigger,
    logger,
    scopeMode: universe.scope.mode,
    scopeNames: universe.resources.map((resource) => resource.name).slice(0, 50),
    startedAt: nowIso(),
    finishedAt: '',
    finished: false,
    total: universe.targets.length,
    checked: 0,
    passed: 0,
    suspect: 0,
    unknown: 0,
    notStarted: 0,
    cancelled: false,
    timedOut: false,
    capReached: false,
    requestCount: 0,
    requestLimit: Math.max(deps.TVBOX_CHECK_MAX_REQUESTS, universe.targets.length * 2),
    sampleChannels: Boolean(sampleChannels),
    liveLists: 0,
    channels: 0,
    badLines: 0,
    suspectNames: [],
    liveResults: [],
    exceptionCount: 0,
    hostNext: new Map(),
    targetTimers: new Map(),
    controller: new AbortController(),
    queue: universe.targets,
  };
}

// SR2：后台 executeRun 崩溃收尾（脱敏错误 + 置 interrupted，try 吞错保持 base）。
function markRunCrashed(state, err, deps) {
  moduleLogger(deps.LOG_MODULE, state.logger).error('TVBox 体检批次执行失败', {
    runId: state.runId,
    checked: state.checked,
    error: errText(err, { stripControl: true }),
  });
  state.timedOut = true;
  state.finished = true;
  activeRuns.delete(state.runId);
  if (activeRunState.id === state.runId) activeRunState.id = '';
  try {
    db.prepare(
      `UPDATE tvbox_check_runs
         SET finished_at = ?, interrupted = 1, not_started = MAX(0, total - checked),
             duration_ms = ? WHERE run_id = ?`,
    ).run(deps.nowIso(), Math.max(0, Date.now() - Date.parse(state.startedAt)), state.runId);
  } catch {
    /* ignore */
  }
}

export function createStartTvboxCheckRun(deps, executeRun) {
  return async function startTvboxCheckRun({
    scope = {},
    sampleChannels = false,
    trigger = 'manual',
    logger = deps.checkLogger,
  } = {}) {
    const active = getActiveRunState();
    if (active && !active.finished) {
      throw new HttpError(409, '已有 TVBox 体检批次在运行，请稍后再试');
    }
    const universe = deps.buildTvboxUniverse({ scope });
    if (!universe.targets.length) {
      throw new HttpError(400, '所选 TVBox 资源没有可体检目标');
    }
    const state = buildRunState(universe, trigger, logger, sampleChannels, deps.nowIso, deps);

    insertRunRow(state, {
      scopeMode: universe.scope.mode,
      resourceIds: universe.scope.resourceIds,
      scopeNames: state.scopeNames,
    });
    activeRuns.set(state.runId, state);
    activeRunState.id = state.runId;
    executeRun(state).catch((err) => markRunCrashed(state, err, deps));

    return {
      runId: state.runId,
      total: universe.targets.length,
      resources: universe.resources.length,
      remaining: Math.max(0, universe.totalResources - universe.resources.length),
      truncatedTargets: universe.truncatedTargets,
      startedAt: state.startedAt,
    };
  };
}
