/*
 * 书源体检 run 域范围/启动/取消/单条复检与域工厂（S4-17 自 src/book-source-checks.js
 * 原样移出，startBookSourceCheckRun 按原顺序分段，校验/建批/接线顺序未重排）。
 *
 * 接线（根门面注入，目录不反向 import 门面、不 import fetch/ 私有目录）：
 * buildBookSourceUniverse/insertCheckRow/latestRows/purgeBookSourceCheckData/rowToCheck/
 * nowIso/statusLabel/BOOK_SOURCE_CHECK_MAX_SOURCES|MAX_REQUESTS/LOG_MODULE/checkLogger/
 * fetchWithRedirects 等经 createBookSourceRunDomain(deps) 传入；timing 活引用同款。
 * activeRuns/activeRunId/getActiveRunState/publicRun 等单主状态在 ./state.js。
 */
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { randomToken } from '../../../infra/crypto.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import {
  activeRuns,
  getActiveRunState,
  parseJsonArray,
  publicRun,
  runLimitStateWithDeps,
  setActiveRunId,
  clearActiveRunId,
  singleLimitStateWithDeps,
} from './state.js';
import {
  combineBookSourceProbes,
  createProbeState,
  probeBookSourceEntryWithDeps,
  probeBookSourceUrlWithDeps,
  finalizeSourceTimeoutWithDeps,
} from './probe.js';
import {
  executeRunWithDeps,
  insertRunRow,
  notifyCompletedRunWithDeps,
  shouldNotifyBookSourceRun,
  buildBookSourceNotificationWithDeps,
} from './execute.js';

function normalizeScopeInput(scope = {}) {
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const resourceIds = Array.isArray(scope.resourceIds)
    ? [...new Set(scope.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  return { mode, resourceIds };
}

function universeForScope(deps, scope) {
  if (scope.mode === 'selected') {
    // 显式空选择不能回退成“全部启用合集”，否则会绕过前端空范围禁用并误建批次。
    if (!scope.resourceIds.length) {
      return {
        universe: {
          sources: [],
          resources: [],
          collections: [],
          parseErrorCount: 0,
          disabledResourceCount: 0,
        },
        resources: [],
      };
    }
    return {
      universe: deps.buildBookSourceUniverse({ resourceIds: scope.resourceIds }),
      resources: null,
    };
  }
  return { universe: deps.buildBookSourceUniverse({ resourceIds: null }), resources: null };
}

function checkableEntries(universe) {
  return universe.sources.filter((entry) => !entry.disabled);
}

function sortForCheck(entries, latestMap) {
  return [...entries].sort((a, b) => {
    const aAt = Date.parse(latestMap.get(a.hash)?.checked_at || '') || 0;
    const bAt = Date.parse(latestMap.get(b.hash)?.checked_at || '') || 0;
    if (aAt !== bAt) return aAt - bAt;
    const nameCompare = String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
    if (nameCompare !== 0) return nameCompare;
    return a.hash.localeCompare(b.hash);
  });
}

function latestMapWithDeps(deps) {
  const map = new Map();
  for (const row of deps.latestRows()) map.set(row.source_hash, row);
  return map;
}

function estimateBookSourceCheckScopeWithDeps(deps, inputScope = {}, { now = Date.now() } = {}) {
  const scope = normalizeScopeInput(inputScope);
  const { universe } = universeForScope(deps, scope);
  const entries = checkableEntries(universe);
  const active = getActiveRunState();
  return {
    mode: scope.mode,
    resourceIds: scope.resourceIds,
    collections: universe.collections,
    total: entries.length,
    remaining: Math.max(0, entries.length - deps.BOOK_SOURCE_CHECK_MAX_SOURCES),
    limitedTo: deps.BOOK_SOURCE_CHECK_MAX_SOURCES,
    disabledSources: universe.sources.filter((entry) => entry.disabled).length,
    parseErrorCount: universe.parseErrorCount,
    rateLimit: runLimitStateWithDeps(deps, now),
    activeRun: active && !active.finished ? publicRun(null, active) : null,
  };
}

function assertRunStartable(deps, scope, trigger, now) {
  const active = getActiveRunState();
  if (active && !active.finished) {
    throw new HttpError(409, '已有体检批次在运行，请稍后再试');
  }

  // 先校验范围是否为空：0 条可体检书源必须返回 400，且不创建批次、不消耗手动限频。
  const normalized = normalizeScopeInput(scope);
  const { universe } = universeForScope(deps, normalized);
  const entries = checkableEntries(universe);
  if (!entries.length) {
    throw new HttpError(400, '所选合集没有可体检的书源');
  }

  if (trigger !== 'auto') {
    const limit = runLimitStateWithDeps(deps, now, 'manual');
    if (limit.limited) {
      const { retryAfterSeconds, nextAllowedAt } = limit;
      throw new HttpError(429, '手动体检每 5 分钟只能发起一次', {
        retryAfterSeconds,
        nextAllowedAt,
      });
    }
  }
  return { normalized, universe, entries };
}

function buildRunState(deps, normalized, universe, selected, trigger, logger) {
  return {
    runId: `${Date.now().toString(36)}-${randomToken(4)}`,
    logger,
    trigger,
    scopeMode: normalized.mode,
    scopeNames: universe.collections.map((collection) => collection.name).slice(0, 50),
    startedAt: deps.nowIso(),
    finishedAt: '',
    finished: false,
    total: selected.length,
    checked: 0,
    passed: 0,
    suspect: 0,
    unknown: 0,
    notStarted: 0,
    cancelled: false,
    timedOut: false,
    capReached: false,
    requestCount: 0,
    requestLimit: deps.BOOK_SOURCE_CHECK_MAX_REQUESTS,
    suspectCollections: [],
    exceptionCount: 0,
    hostNext: new Map(),
    sourceTimers: new Map(),
    controller: new AbortController(),
    queue: selected,
  };
}

function interruptRunAfterFailure(deps, state, err) {
  moduleLogger(deps.LOG_MODULE, state.logger).error('书源体检批次执行失败', {
    runId: state.runId,
    checked: state.checked,
    error: errText(err, { stripControl: true }),
  });
  state.timedOut = true;
  state.finished = true;
  activeRuns.delete(state.runId);
  clearActiveRunId(state.runId);
  try {
    db.prepare(
      `UPDATE book_source_check_runs
       SET finished_at = ?, interrupted = 1, not_started = MAX(0, total - checked),
           duration_ms = ?
       WHERE run_id = ?`,
    ).run(deps.nowIso(), Math.max(0, Date.now() - Date.parse(state.startedAt)), state.runId);
  } catch {
    /* ignore */
  }
}

/** 手动/自动发起一批体检；立即返回，后台执行。 */
async function startBookSourceCheckRunWithDeps(
  deps,
  { scope = {}, trigger = 'manual', now = Date.now(), logger = deps.checkLogger } = {},
) {
  const { normalized, universe, entries } = assertRunStartable(deps, scope, trigger, now);

  const latest = latestMapWithDeps(deps);
  const sorted = sortForCheck(entries, latest);
  const selected = sorted.slice(0, deps.BOOK_SOURCE_CHECK_MAX_SOURCES);
  const remaining = Math.max(0, sorted.length - selected.length);

  const state = buildRunState(deps, normalized, universe, selected, trigger, logger);

  insertRunRow(state, {
    scopeMode: normalized.mode,
    resourceIds: normalized.resourceIds,
    scopeNames: state.scopeNames,
    skippedResources: universe.collections
      .filter((collection) => collection.parseError)
      .map((collection) => ({ name: collection.name, reason: 'resource_parse_error' })),
  });
  activeRuns.set(state.runId, state);
  setActiveRunId(state.runId);
  executeRunWithDeps(deps, state).catch((err) => {
    interruptRunAfterFailure(deps, state, err);
  });

  return {
    runId: state.runId,
    total: selected.length,
    remaining,
    limit: deps.BOOK_SOURCE_CHECK_MAX_SOURCES,
    startedAt: state.startedAt,
  };
}

export function getBookSourceCheckRun(runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  const row = db.prepare('SELECT * FROM book_source_check_runs WHERE run_id = ?').get(id);
  if (!row) throw new HttpError(404, '体检批次不存在或已过期');
  return publicRun(row, state || null);
}

export function cancelBookSourceCheckRun(runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  if (!state || state.finished) {
    const row = db.prepare('SELECT * FROM book_source_check_runs WHERE run_id = ?').get(id);
    if (!row) throw new HttpError(404, '体检批次不存在或已过期');
    if (row.finished_at) throw new HttpError(409, '体检批次已结束');
    throw new HttpError(409, '体检批次已中断，请重新发起');
  }
  if (state.cancelled) return { runId: id, cancelled: true };
  state.cancelled = true;
  db.prepare('UPDATE book_source_check_runs SET cancelled = 1 WHERE run_id = ?').run(id);
  state.controller.abort();
  return { runId: id, cancelled: true };
}

export async function runSingleBookSourceCheckWithDeps(deps, hash, { now = Date.now() } = {}) {
  const active = getActiveRunState();
  if (active && !active.finished) {
    throw new HttpError(409, '体检批次进行中，请稍后再试');
  }
  const universe = deps.buildBookSourceUniverse({
    resourceIds: null,
    includeDisabledResources: true,
  });
  const entry = universe.sources.find((candidate) => candidate.hash === String(hash));
  if (!entry) throw new HttpError(404, '书源不存在或已从合集移除');
  if (entry.disabled) throw new HttpError(400, '该书源已停用，不参与体检');

  const limit = singleLimitStateWithDeps(deps, entry.hash, now);
  if (limit.limited) {
    throw new HttpError(429, '同一书源 5 分钟内只能复检一次', {
      retryAfterSeconds: limit.retryAfterSeconds,
      nextAllowedAt: limit.nextAllowedAt,
    });
  }

  const started = Date.now();
  const controller = new AbortController();
  let sourceTimedOut = false;
  const timer = setTimeout(() => {
    sourceTimedOut = true;
    controller.abort();
  }, deps.getTiming().sourceBudgetMs);
  timer.unref?.();
  let result;
  try {
    result = await probeBookSourceEntryWithDeps(deps, entry, {
      trigger: 'single',
      signal: controller.signal,
      deadlineAt: started + deps.getTiming().sourceBudgetMs,
      probeState: createProbeState({ requestLimit: 4 }),
      isCancelled: () => false,
      isRunTimedOut: () => false,
      isSourceTimedOut: () => sourceTimedOut,
    });
  } finally {
    clearTimeout(timer);
  }
  if (sourceTimedOut) {
    result.status = 'unknown';
    result.reasonCode = 'incomplete';
  }
  deps.insertCheckRow(result);
  deps.purgeBookSourceCheckData();
  const row = db.prepare('SELECT * FROM book_source_checks WHERE id = last_insert_rowid()').get();
  return { check: deps.rowToCheck(row), statusLabel: deps.statusLabel(result.status) };
}

export function createBookSourceRunDomain(deps) {
  const probeBookSourceUrl = (url, options = {}) => probeBookSourceUrlWithDeps(deps, url, options);
  const probeBookSourceEntry = (entry, options = {}) =>
    probeBookSourceEntryWithDeps(deps, entry, options);
  const finalizeSourceTimeout = (entry, stage, elapsedMs, trigger, runId, cancelled) =>
    finalizeSourceTimeoutWithDeps(deps, entry, stage, elapsedMs, trigger, runId, cancelled);
  // base 导出签名为解构首参（arity=1）；这里原样保留形参形态，公共 arity 不变。
  const buildBookSourceNotification = ({ checked, passed, suspect, collectionNames = [] }) =>
    buildBookSourceNotificationWithDeps(deps, { checked, passed, suspect, collectionNames });
  const runLimitState = (now = Date.now(), trigger = 'manual') =>
    runLimitStateWithDeps(deps, now, trigger);
  const singleLimitState = (hash, now = Date.now()) => singleLimitStateWithDeps(deps, hash, now);
  const notifyCompletedRun = (state, options = {}) =>
    notifyCompletedRunWithDeps(deps, state, options);
  const latestMap = () => latestMapWithDeps(deps);
  const estimateBookSourceCheckScope = (inputScope = {}, options = {}) =>
    estimateBookSourceCheckScopeWithDeps(deps, inputScope, options);
  const startBookSourceCheckRun = (options = {}) => startBookSourceCheckRunWithDeps(deps, options);
  const runSingleBookSourceCheck = (hash, options = {}) =>
    runSingleBookSourceCheckWithDeps(deps, hash, options);
  return {
    probeBookSourceUrl,
    probeBookSourceEntry,
    combineBookSourceProbes,
    shouldNotifyBookSourceRun,
    buildBookSourceNotification,
    runLimitState,
    singleLimitState,
    finalizeSourceTimeout,
    notifyCompletedRun,
    latestMap,
    estimateBookSourceCheckScope,
    startBookSourceCheckRun,
    getBookSourceCheckRun,
    cancelBookSourceCheckRun,
    runSingleBookSourceCheck,
    getActiveRunState,
    publicRun,
    parseJsonArray,
    activeRuns,
  };
}
