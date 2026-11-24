import { db } from '../../../db.js';
import { TVBOX_LIVE_CACHE_TTL_MS } from './constants.js';
import { isoFrom } from './helpers.js';

/*
 * TVBox 体检频道缓存查询（S6-6b-2 自 src/tvbox-checks.js 移出）。
 * 3 处 SQL 文本/占位符/返回列与 base 逐字一致；缓存 = 最近一次产出频道的批次，
 * 旧批次行保留给历史详情，不参与预览。资源内容变更时立即失效。
 */

/** 资源内容变更时立即让频道缓存失效。 */
export function invalidateTvboxLiveChannels(resourceId) {
  return db.prepare('DELETE FROM tvbox_live_channels WHERE resource_id = ?').run(Number(resourceId))
    .changes;
}

export function getResourceChannels(resourceId, { now = Date.now() } = {}) {
  const cutoff = isoFrom(now - TVBOX_LIVE_CACHE_TTL_MS);
  const latest = db
    .prepare(
      `SELECT run_id FROM tvbox_live_channels
       WHERE resource_id = ? AND checked_at >= ?
       ORDER BY checked_at DESC, id DESC LIMIT 1`,
    )
    .get(Number(resourceId), cutoff);
  if (!latest) return [];
  return db
    .prepare(
      `SELECT * FROM tvbox_live_channels
       WHERE resource_id = ? AND run_id = ? AND checked_at >= ?
       ORDER BY target_hash ASC, channel_index ASC, id ASC`,
    )
    .all(Number(resourceId), latest.run_id || '', cutoff);
}
