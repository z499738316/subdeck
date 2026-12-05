/* TVBox 体检作业（DB 持久 + 进程内执行器；可选频道抽检）。 */
import { HttpError } from '../../../infra/errors.js';
import { newCheckRunId } from '../ids.js';
import { tvboxRunView } from '../check-run-view.js';
import { buildTvboxUniverse } from './universe.js';
import { findResourceRowById } from '../repository.js';
import {
  DEFAULT_TIMING,
  DEFAULT_TVBOX_UA,
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_SAMPLE_MAX,
  TVBOX_SAMPLE_PER_LIST,
} from './constants.js';
import { insertRunRow } from './rows.js';
import { executeRun, finalizeRun } from './execute.js';

function activeState(ctx) {
  return ctx.activeRunId ? ctx.activeRuns.get(ctx.activeRunId) || null : null;
}

function setActive(ctx, state) {
  ctx.activeRuns.set(state.id, state);
  ctx.activeRunId = state.id;
}

function clearActive(ctx, state) {
  if (ctx.activeRunId === state.id) ctx.activeRunId = '';
  ctx.activeRuns.delete(state.id);
}

function requireRow(ctx, id) {
  return ctx.db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(String(id)) || null;
}

function assertSelectedResources(ctx, scope) {
  if (scope.mode !== 'selected') return;
  for (const [index, id] of scope.resourceIds.entries()) {
    const row = findResourceRowById(ctx.db, id);
    if (!row || row.kind !== 'tvbox_json') {
      throw new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [
          { path: `body.scope.resourceIds[${index}]`, message: '资源不存在或不是 TVBox 源' },
        ],
      });
    }
  }
}

function buildState(ctx, universe, trigger, now) {
  return {
    id: newCheckRunId('tvbox', now),
    type: 'tvbox',
    status: 'running',
    trigger,
    scope: universe.scope,
    createdAt: new Date(now).toISOString(),
    startedAt: new Date(now).toISOString(),
    finishedAt: '',
    finished: false,
    cancelled: false,
    timedOut: false,
    capReached: false,
    total: universe.targets.length,
    checked: 0,
    passed: 0,
    suspect: 0,
    suspectNames: [],
    unknown: 0,
    requestCount: 0,
    // 01 §8 冻结 1200；不做 max(1200, targets*2) 放宽，超限即 capReached 并停止推进。
    requestLimit: ctx.maxRequests,
    truncatedTargets: universe.truncatedTargets,
    sampleChannels: universe.scope.sampleChannels,
    liveLists: 0,
    channels: 0,
    badLines: 0,
    liveResults: [],
    queue: universe.targets.slice(0, ctx.maxTargets),
    targetTimers: new Map(),
    hostNext: new Map(),
    controller: new AbortController(),
  };
}

function startRun(ctx, { scope = {}, trigger = 'manual' } = {}) {
  const current = activeState(ctx);
  if (current && !current.finished) {
    throw new HttpError(409, '已有 TVBox 体检作业在运行', {
      code: 'check_run_active',
      details: { activeRunId: current.id },
    });
  }
  const universe = buildTvboxUniverse(ctx.db, { scope });
  assertSelectedResources(ctx, universe.scope);
  if (!universe.targets.length) {
    throw new HttpError(409, '所选 TVBox 资源没有可体检目标', { code: 'check_scope_empty' });
  }
  const now = ctx.clock();
  const state = buildState(ctx, universe, trigger, now);
  insertRunRow(
    ctx.db,
    state,
    universe.scope,
    universe.scope.resourceIds,
    universe.resources.map((resource) => resource.name).slice(0, 50),
  );
  setActive(ctx, state);
  executeRun({ ...ctx, clearActive: (target) => clearActive(ctx, target) }, state).catch(() => {
    finalizeRun(ctx, state, ctx.clock(), { interrupted: true });
    clearActive(ctx, state);
  });
  return {
    state,
    remaining: Math.max(0, universe.totalResources - universe.resources.length),
    truncatedTargets: universe.truncatedTargets,
  };
}

function getRun(ctx, id) {
  const state = ctx.activeRuns.get(String(id)) || null;
  const row = requireRow(ctx, id);
  if (!row) throw new HttpError(404, '体检作业不存在', { code: 'check_run_not_found' });
  return tvboxRunView(row, state);
}

function cancelRun(ctx, id) {
  const state = ctx.activeRuns.get(String(id)) || null;
  const row = requireRow(ctx, id);
  if (!row) throw new HttpError(404, '体检作业不存在', { code: 'check_run_not_found' });
  if (state && !state.finished) {
    if (state.cancelled) return { view: tvboxRunView(row, state), firstTime: false };
    state.cancelled = true;
    finalizeRun(ctx, state, ctx.clock());
    clearActive(ctx, state);
    return { view: tvboxRunView(requireRow(ctx, id), state), firstTime: true };
  }
  if (row.cancelled) return { view: tvboxRunView(row, null), firstTime: false };
  const view = tvboxRunView(row, null);
  throw new HttpError(409, '作业已结束，不能取消', {
    code: 'invalid_state_transition',
    details: { status: view.status },
  });
}

function listRuns(ctx) {
  return ctx.db
    .prepare('SELECT * FROM tvbox_check_runs ORDER BY started_at DESC')
    .all()
    .map((row) => ({ row, state: ctx.activeRuns.get(row.run_id) || null }));
}

export function createTvboxRuns({
  db,
  probeTarget,
  notify = null,
  fetchImpl,
  assertSafeUrl,
  clock = Date.now,
  timing = DEFAULT_TIMING,
  maxRequests = TVBOX_CHECK_MAX_REQUESTS,
  maxTargets = TVBOX_CHECK_MAX_TARGETS,
} = {}) {
  if (!db) throw new Error('TVBox 作业需要 db');
  if (typeof probeTarget !== 'function') throw new Error('TVBox 作业需要 probeTarget');
  const ctx = {
    db,
    probeTarget,
    notify: typeof notify === 'function' ? notify : null,
    now: clock,
    clock,
    nowIso: () => new Date(clock()).toISOString(),
    timing,
    fetchImpl,
    assertSafeUrl,
    DEFAULT_TVBOX_UA,
    sampleMax: TVBOX_SAMPLE_MAX,
    samplePerList: TVBOX_SAMPLE_PER_LIST,
    maxRequests,
    maxTargets,
    activeRuns: new Map(),
    activeRunId: '',
  };
  return {
    start: (input) => startRun(ctx, input),
    get: (id) => getRun(ctx, id),
    cancel: (id) => cancelRun(ctx, id),
    list: () => listRuns(ctx),
    active: () => activeState(ctx),
    activeRuns: ctx.activeRuns,
    clearActive: (state) => clearActive(ctx, state),
  };
}
