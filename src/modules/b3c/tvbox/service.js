/* TVBox 体检域服务：目标探测 + 作业 + 汇总 + 多仓预览。 */
import { safeHost } from '../../../shared/net-guard.js';
import { detectBookSourceChallenge } from '../book-source/challenge.js';
import {
  DEFAULT_TIMING,
  DEFAULT_TVBOX_UA,
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_TARGETS,
  clampText,
} from './constants.js';
import { createTvboxFetchDomain } from './fetch-domain.js';
import { probeTvboxTargetWithDeps } from './probe.js';
import { createTvboxRuns } from './run.js';
import { getTvboxCheckSummary } from './summary.js';
import { previewTvboxAggregate } from './preview.js';

export function createTvboxServices({
  db,
  fetchImpl,
  assertSafeUrl,
  dispatch = null,
  clock = Date.now,
  timing: timingOverride = null,
  maxRequests = TVBOX_CHECK_MAX_REQUESTS,
  maxTargets = TVBOX_CHECK_MAX_TARGETS,
} = {}) {
  if (!db) throw new Error('TVBox 体检服务需要 db');
  if (typeof fetchImpl !== 'function') throw new Error('TVBox 体检服务需要 fetchImpl');
  if (typeof assertSafeUrl !== 'function') throw new Error('TVBox 体检服务需要 assertSafeUrl');
  const timing = { ...DEFAULT_TIMING, ...(timingOverride || {}) };
  const getTiming = () => timing;
  const { fetchWithRedirects, parseTvboxLiveList } = createTvboxFetchDomain({
    fetchImpl,
    assertSafeUrl,
    safeHost,
    detectBookSourceChallenge,
    getTiming,
    clampText,
    DEFAULT_TVBOX_UA,
  });
  const probeDeps = {
    DEFAULT_TVBOX_UA,
    getTiming,
    fetchImpl,
    assertSafeUrl,
    safeHost,
    detectBookSourceChallenge,
    parseTvboxLiveList,
    clampText,
    fetchWithRedirects,
  };
  const probeTarget = (target, options) => probeTvboxTargetWithDeps(probeDeps, target, options);
  const runs = createTvboxRuns({
    db,
    probeTarget,
    notify: dispatch,
    fetchImpl,
    assertSafeUrl,
    clock,
    timing,
    maxRequests,
    maxTargets,
  });
  return {
    summary: () => getTvboxCheckSummary(db, { runs, clock, timing }),
    preview: (input, options) => previewTvboxAggregate(db, input, options),
    startRun: (input) => runs.start(input),
    getRun: (id) => runs.get(id),
    cancelRun: (id) => runs.cancel(id),
    listRuns: () => runs.list(),
    activeRun: () => runs.active(),
    getRunRow: (id) =>
      db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(String(id)) || null,
    timing,
  };
}
