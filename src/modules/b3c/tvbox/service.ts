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
import type { TvboxFetchDeps } from './fetch.js';
import type { TvboxProbeDeps, TvboxProbeOptions } from './probe.js';
import type { TvboxStartInput } from './run.js';
import type { TvboxScopedTarget } from './universe.js';
import type { PreviewOpts } from './preview.js';
import type { TvboxTiming } from './constants.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface TvboxServiceOptions {
  db?: PlatformDatabase;
  fetchImpl?: TvboxFetchDeps['fetchImpl'];
  assertSafeUrl?: TvboxFetchDeps['assertSafeUrl'];
  dispatch?: ((payload: { [key: string]: unknown }) => unknown) | null;
  clock?: () => number;
  timing?: Partial<TvboxTiming> | null;
  maxRequests?: number;
  maxTargets?: number;
}

// 参数类型化后保持内部单行箭头以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
export function createTvboxServices({
  db,
  fetchImpl,
  assertSafeUrl,
  dispatch = null,
  clock = Date.now,
  timing: timingOverride = null,
  maxRequests = TVBOX_CHECK_MAX_REQUESTS,
  maxTargets = TVBOX_CHECK_MAX_TARGETS,
}: TvboxServiceOptions = {}) {
  if (!db) throw new Error('TVBox 体检服务需要 db');
  if (typeof fetchImpl !== 'function') throw new Error('TVBox 体检服务需要 fetchImpl');
  if (typeof assertSafeUrl !== 'function') throw new Error('TVBox 体检服务需要 assertSafeUrl');
  const timing = { ...DEFAULT_TIMING, ...(timingOverride || {}) };
  const { fetchWithRedirects, parseTvboxLiveList } = createTvboxFetchDomain({
    fetchImpl,
    assertSafeUrl,
    safeHost,
    detectBookSourceChallenge,
    getTiming: () => timing,
    clampText,
    DEFAULT_TVBOX_UA,
  });
  const probeDeps: TvboxProbeDeps = {
    DEFAULT_TVBOX_UA,
    getTiming: () => timing,
    fetchImpl,
    assertSafeUrl,
    safeHost,
    detectBookSourceChallenge,
    parseTvboxLiveList,
    clampText,
    fetchWithRedirects,
  };
  const probeTarget = (target: TvboxScopedTarget, options?: TvboxProbeOptions) => probeTvboxTargetWithDeps(probeDeps, target, options);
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
    preview: (input: unknown, options?: PreviewOpts) => previewTvboxAggregate(db, input, options),
    startRun: (input?: TvboxStartInput) => runs.start(input),
    getRun: (id: unknown) => runs.get(id),
    cancelRun: (id: unknown) => runs.cancel(id),
    listRuns: () => runs.list(),
    activeRun: () => runs.active(),
    getRunRow: (id: unknown) => db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(String(id)) || null,
    timing,
    dispose: (options?: { budgetMs?: number } | number) => runs.dispose(options),
    stopActiveRuns: (options?: { budgetMs?: number } | number) => runs.dispose(options),
  };
}
