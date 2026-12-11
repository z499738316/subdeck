/* TVBox 体检汇总（01 §5.4：pass→passed；lastRun/activeRun 为 CheckRunView）。 */
import {
  TVBOX_CHECK_MAX_RESOURCES,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_SAMPLE_MAX,
  TVBOX_SAMPLE_PER_LIST,
} from './constants.js';
import { tvboxRunView } from '../check-run-view.js';
import { buildTvboxUniverse } from './universe.js';
import { latestCheckRows, latestRunRow } from './rows.js';
import type { TvboxTiming } from './constants.js';
import type { TvboxCheckRow } from './rows.js';
import type { TvboxRunState } from './run.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

interface CountRow extends SqlRow {
  n: number;
}

export function getTvboxCheckSummary(
  db: PlatformDatabase,
  {
    runs,
    clock = Date.now,
    timing,
  }: { runs?: { active(): TvboxRunState | null }; clock?: () => number; timing?: TvboxTiming } = {},
) {
  const universe = buildTvboxUniverse(db, { scope: { mode: 'all' } });
  const latest = new Map<string, TvboxCheckRow>();
  for (const row of latestCheckRows(db, clock())) {
    latest.set(`${row.resource_id}:${row.target_hash}`, row);
  }
  const counts = { passed: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let lastCheckedAt = '';
  for (const target of universe.targets) {
    const row = latest.get(`${target.resourceId}:${target.hash}`);
    if (!row) counts.unchecked += 1;
    else if (row.status === 'pass') counts.passed += 1;
    else if (row.status === 'suspect') counts.suspect += 1;
    else counts.unknown += 1;
    if (row?.checked_at && (!lastCheckedAt || row.checked_at > lastCheckedAt)) {
      lastCheckedAt = row.checked_at;
    }
  }
  const active = runs?.active?.() || null;
  const lastRun = latestRunRow(db);
  const activeState = active && !active.finished ? active : null;
  const templateRows = db
    .prepare(
      `SELECT COUNT(*) AS n FROM resources
       WHERE kind = 'tvbox_json' AND merged_into IS NULL AND enabled = 1
         AND (tvbox_epg_template <> '' OR tvbox_logo_template <> '')`,
    )
    .get() as CountRow | undefined;
  const templateResources = Number(templateRows?.n) || 0;
  return {
    resources: universe.resources.length,
    totalResources: universe.totalResources,
    multiRepoResources: universe.multiRepoResources,
    targets: universe.targets.length,
    ...counts,
    lastCheckedAt,
    lastRun: lastRun ? tvboxRunView(lastRun, null) : null,
    activeRun: activeState ? tvboxRunView(null, activeState) : null,
    parseErrors: universe.parseErrors,
    autoEnabled: false,
    templateResources,
    limits: {
      maxResources: TVBOX_CHECK_MAX_RESOURCES,
      maxTargets: TVBOX_CHECK_MAX_TARGETS,
      concurrency: 4,
      hostIntervalMs: timing.hostIntervalMs,
      requestTimeoutMs: timing.requestTimeoutMs,
      runBudgetMs: timing.runBudgetMs,
      samplePerList: TVBOX_SAMPLE_PER_LIST,
      sampleMax: TVBOX_SAMPLE_MAX,
    },
  };
}
