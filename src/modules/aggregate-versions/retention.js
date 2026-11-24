import {
  deleteAggregateVersionRowsByIds,
  listAggregateVersionAggregateIds,
  listAggregateVersionRowsForCleanup,
} from '../../db.js';
import { readVersionRetention } from '../../settings.js';
import { moduleLogger } from '../../infra/logger.js';
import {
  CLEANUP_BATCH_SIZE,
  LOG_MODULE,
  aggregateVersionLogger,
  errName,
  parsePositiveInt,
} from './shared.js';

/* ------------------------------------------------------------------ */
/* 保留策略                                                            */
/* ------------------------------------------------------------------ */

/** 按数量或天数先到者删除，但始终保留最新 1 个；返回删除条数。 */
export function cleanupAggregateVersions(aggregateId, retention = readVersionRetention()) {
  const id = parsePositiveInt(aggregateId);
  if (id === null) return 0;
  const count = Math.max(1, Number(retention?.count) || 50);
  const days = Math.max(1, Number(retention?.days) || 180);
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = listAggregateVersionRowsForCleanup(id);
  const removeIds = [];
  rows.forEach((row, index) => {
    if (index === 0) return;
    if (index >= count || row.created_at < cutoff) removeIds.push(Number(row.id));
  });
  let removed = 0;
  for (let offset = 0; offset < removeIds.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = removeIds.slice(offset, offset + CLEANUP_BATCH_SIZE);
    if (!batch.length) continue;
    const result = deleteAggregateVersionRowsByIds(batch);
    removed += Number(result.changes) || 0;
  }
  return removed;
}

export function cleanupAllAggregateVersions(
  retention = readVersionRetention(),
  { logger = aggregateVersionLogger } = {},
) {
  let removed = 0;
  let failed = 0;
  const rows = listAggregateVersionAggregateIds();
  for (const row of rows) {
    try {
      removed += cleanupAggregateVersions(row.aggregate_id, retention);
    } catch (err) {
      failed += 1;
      moduleLogger(LOG_MODULE, logger).warn('聚合版本清理失败', {
        aggregateId: Number(row.aggregate_id) || 0,
        error: errName(err),
      });
    }
  }
  return { removed, failed };
}

let retentionTimer = null;

export function startAggregateVersionRetention({
  now = false,
  logger = aggregateVersionLogger,
} = {}) {
  if (retentionTimer) return;
  const run = () => {
    try {
      cleanupAllAggregateVersions(undefined, { logger });
    } catch (err) {
      moduleLogger(LOG_MODULE, logger).warn('聚合版本全库清理失败', { error: errName(err) });
    }
  };
  if (now) run();
  else {
    const initial = setTimeout(run, 0);
    initial.unref?.();
  }
  retentionTimer = setInterval(run, 24 * 60 * 60 * 1000);
  retentionTimer.unref?.();
}

export function stopAggregateVersionRetention() {
  if (!retentionTimer) return;
  clearInterval(retentionTimer);
  retentionTimer = null;
}
