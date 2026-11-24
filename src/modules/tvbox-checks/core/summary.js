import {
  TVBOX_CHECK_MAX_RESOURCES,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_SAMPLE_MAX,
  TVBOX_SAMPLE_PER_LIST,
} from './constants.js';
import {
  buildTvboxUniverse,
  getActiveRunState,
  latestCheckRows,
  latestRunRow,
  publicRun,
} from './domains.js';
import { getTiming } from './timing.js';

/*
 * TVBox 体检看板汇总（S6-6b-2 自 src/tvbox-checks.js 移出）。
 * 计数口径/返回键序与原实现一致；只读最新行与运行状态，不写库。
 */

export function getTvboxCheckSummary({ now = Date.now() } = {}) {
  const universe = buildTvboxUniverse({ scope: { mode: 'all' } });
  const latest = new Map();
  for (const row of latestCheckRows(now)) {
    latest.set(`${row.resource_id}:${row.target_hash}`, row);
  }
  const counts = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let lastCheckedAt = '';
  for (const target of universe.targets) {
    const row = latest.get(`${target.resourceId}:${target.hash}`);
    if (!row) counts.unchecked += 1;
    else counts[row.status] = (counts[row.status] || 0) + 1;
    if (row?.checked_at && (!lastCheckedAt || row.checked_at > lastCheckedAt)) {
      lastCheckedAt = row.checked_at;
    }
  }
  const active = getActiveRunState();
  const lastRun = latestRunRow();
  let templateResources = 0;
  for (const resource of universe.resources) {
    if (resource.tvbox?.epgTemplate || resource.tvbox?.logoTemplate) templateResources += 1;
  }
  return {
    resources: universe.resources.length,
    totalResources: universe.totalResources,
    multiRepoResources: universe.multiRepoResources,
    targets: universe.targets.length,
    ...counts,
    lastCheckedAt,
    lastRun: lastRun ? publicRun(lastRun) : null,
    activeRun: active && !active.finished ? publicRun(null, active) : null,
    parseErrors: universe.parseErrors,
    autoEnabled: false,
    templateResources,
    limits: {
      maxResources: TVBOX_CHECK_MAX_RESOURCES,
      maxTargets: TVBOX_CHECK_MAX_TARGETS,
      concurrency: 4,
      hostIntervalMs: getTiming().hostIntervalMs,
      requestTimeoutMs: getTiming().requestTimeoutMs,
      runBudgetMs: getTiming().runBudgetMs,
      samplePerList: TVBOX_SAMPLE_PER_LIST,
      sampleMax: TVBOX_SAMPLE_MAX,
    },
  };
}
