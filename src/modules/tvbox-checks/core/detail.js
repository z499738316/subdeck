import { db, findResourceById } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { previewTvboxChannelRows } from '../../tvbox/service.js';
import { TVBOX_CHANNEL_STORE_LIMIT } from './constants.js';
import { activeRuns, extractTvboxTargets, publicRun } from './domains.js';
import { rowToChannel, rowToCheck } from './helpers.js';
import { getResourceChannels } from './queries.js';

/*
 * TVBox 体检批次详情（S6-6b-2 自 src/tvbox-checks.js 移出）。
 * 3 处 SQL 文本/占位符/排序/上限与 base 逐字一致；返回结构 run/checks/liveLists/
 * templates 键序不变，模板频道经 service.js 预览（查询串掩码）。
 */

export function getTvboxCheckDetail(runId) {
  const id = String(runId || '');
  const runRow = db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(id);
  if (!runRow) throw new HttpError(404, 'TVBox 体检批次不存在或已过期');
  const active = activeRuns.get(id);
  const rows = db.prepare('SELECT * FROM tvbox_checks WHERE run_id = ? ORDER BY id ASC').all(id);
  const checks = rows.map(rowToCheck);
  const liveLists = [];
  for (const check of checks) {
    if (check.targetType !== 'live') continue;
    const channelRows = db
      .prepare(
        `SELECT * FROM tvbox_live_channels
         WHERE run_id = ? AND resource_id = ? AND target_hash = ?
         ORDER BY channel_index ASC, id ASC LIMIT ?`,
      )
      .all(id, check.resourceId, check.targetHash, TVBOX_CHANNEL_STORE_LIMIT);
    liveLists.push({
      ...check,
      channels: channelRows.map(rowToChannel),
    });
  }
  const resourceIds = [...new Set(checks.map((check) => check.resourceId).filter(Boolean))];
  const templates = [];
  for (const resourceId of resourceIds) {
    const resource = findResourceById(resourceId);
    if (!resource || resource.kind !== 'tvbox_json') continue;
    const channelRows = getResourceChannels(resourceId);
    const channels = channelRows.map(rowToChannel);
    templates.push({
      resourceId,
      resourceName: resource.name,
      epgTemplate: resource.tvbox?.epgTemplate || '',
      logoTemplate: resource.tvbox?.logoTemplate || '',
      multiRepo: extractTvboxTargets(resource).multiRepo,
      preview: previewTvboxChannelRows(channels, resource.tvbox || {}, { limit: 20 }),
    });
  }
  return {
    run: publicRun(runRow, active || null),
    checks,
    liveLists,
    templates,
  };
}
