/* S4-22 C2：run 域唯一组合点（deps 由根门面注入，私有目录不反向 import 根、不引用 fetch/）。
 * executeRun 等 deps 在同一域返回值中查找，避免根被反向依赖；
 * 探测能力（probeTvboxTarget/reserveHostSlot/MAX_REDIRECTS）经根注入的 fetchDeps 活引用读取。 */
import { probeChannelWithDeps } from './channel-sample.js';
import { executeRunWithDeps } from './execute.js';
import { purgeTvboxCheckData, markInterruptedTvboxRuns, stopTvboxChecks } from './lifecycle.js';
import { buildTvboxNotification, notifyCompletedRun, shouldNotifyTvboxRun } from './notify.js';
import {
  cancelTvboxCheckRunWithDeps,
  getTvboxCheckRunWithDeps,
  latestCheckRows,
  latestRunRow,
  listTvboxCheckRuns,
} from './queries.js';
import { buildTvboxUniverse } from './scope.js';
import { createStartTvboxCheckRun } from './start.js';
import { activeRunState, activeRuns, getActiveRunState, publicRun } from './state.js';
import { analyzeTvboxTargetUrl, extractTvboxTargets } from './targets.js';

export function createTvboxRunDomain(deps, fetchDeps) {
  const domain = {
    ...deps,
    purgeTvboxCheckData: (now = Date.now()) => purgeTvboxCheckData(now, deps),
  };
  domain.buildTvboxUniverse = buildTvboxUniverse.bind(null, deps);
  // fetchDeps 活引用：根在 fetch 工厂完成后回填同一对象的属性，执行期惰性读取。
  Object.defineProperty(domain, 'probeTvboxTarget', { get: () => fetchDeps.probeTvboxTarget });
  Object.defineProperty(domain, 'reserveHostSlot', { get: () => fetchDeps.reserveHostSlot });
  Object.defineProperty(domain, 'MAX_REDIRECTS', { get: () => fetchDeps.MAX_REDIRECTS });
  const executeRun = executeRunWithDeps.bind(null, domain);
  const markInterrupted = () => markInterruptedTvboxRuns(Date.now(), deps);
  return {
    activeRuns,
    activeRunState,
    getActiveRunState,
    publicRun,
    analyzeTvboxTargetUrl,
    extractTvboxTargets: (resource) => extractTvboxTargets(resource, deps),
    buildTvboxUniverse: domain.buildTvboxUniverse,
    executeRun,
    startTvboxCheckRun: createStartTvboxCheckRun(domain, executeRun),
    getTvboxCheckRun: getTvboxCheckRunWithDeps.bind(null, deps),
    cancelTvboxCheckRun: cancelTvboxCheckRunWithDeps.bind(null, deps),
    listTvboxCheckRuns: (limit = deps.TVBOX_CHECK_HISTORY_LIMIT) => listTvboxCheckRuns(limit, deps),
    latestRunRow,
    latestCheckRows: (now = Date.now()) => latestCheckRows(now, deps),
    probeChannel: probeChannelWithDeps.bind(null, domain),
    shouldNotifyTvboxRun,
    buildTvboxNotification: (state) => buildTvboxNotification(state, deps),
    notifyCompletedRun: (state, options = {}) => notifyCompletedRun(state, options, deps),
    purgeTvboxCheckData: domain.purgeTvboxCheckData,
    markInterruptedTvboxRuns: markInterrupted,
    stopTvboxChecks,
    startTvboxChecks: () => {
      markInterrupted();
      domain.purgeTvboxCheckData();
    },
  };
}
