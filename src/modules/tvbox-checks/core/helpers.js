import { STATUS_LABELS } from './constants.js';
import { tvboxReasonLabel, tvboxStatusLabel, tvboxTargetTypeLabel } from './labels.js';

export { clampText } from '../../../shared/string.js';

/* TVBox 体检共享小工具与行映射（S6-6b-2 自 src/tvbox-checks.js 原样移出）。 */

export function nowIso() {
  return new Date().toISOString();
}

export function isoFrom(ms) {
  return new Date(ms).toISOString();
}

export function rowToCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id || '',
    resourceId:
      row.resource_id === null || row.resource_id === undefined ? null : Number(row.resource_id),
    resourceName: row.resource_name || '',
    targetHash: row.target_hash || '',
    targetType: row.target_type || 'site',
    targetTypeLabel: tvboxTargetTypeLabel(row.target_type),
    targetName: row.target_name || '',
    host: row.host || '',
    status: row.status,
    statusLabel: tvboxStatusLabel(row.status),
    reasonCode: row.reason_code || '',
    reasonLabel: tvboxReasonLabel(row.reason_code),
    httpStatus: Number(row.http_status) || 0,
    redirects: Number(row.redirects) || 0,
    elapsedMs: Number(row.elapsed_ms) || 0,
    bodyBytes: Number(row.body_bytes) || 0,
    attempts: Number(row.attempts) || 0,
    channelCount: Number(row.channel_count) || 0,
    groupCount: Number(row.group_count) || 0,
    badLineCount: Number(row.bad_line_count) || 0,
    parseStatus: row.parse_status || '',
    trigger: row.trigger || '',
    checkedAt: row.checked_at,
  };
}

export function rowToChannel(row) {
  if (!row) return null;
  return {
    name: row.channel_name || '',
    group: row.group_name || '',
    tvgId: row.tvg_id || '',
    host: row.host || '',
    reachable: row.reachable || 'untested',
    reachableLabel: STATUS_LABELS[row.reachable] || '未抽检',
  };
}
