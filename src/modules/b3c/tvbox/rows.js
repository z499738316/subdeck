/* TVBox 体检行/频道缓存（注入 db；SQL 与旧实现一致）。 */
import { TVBOX_LIVE_CACHE_TTL_MS } from './constants.js';
import {
  clampText,
  tvboxReasonLabel,
  tvboxStatusLabel,
  tvboxTargetTypeLabel,
} from './constants.js';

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
  return {
    name: row.channel_name || '',
    group: row.group_name || '',
    tvgId: row.tvg_id || '',
    host: row.host || '',
    reachable: row.reachable || 'untested',
  };
}

export function insertRunRow(db, state, scope, resourceIds, scopeNames) {
  db.prepare(
    `INSERT INTO tvbox_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out,
       interrupted, request_count, duration_ms, sample_channels, live_lists,
       channels, bad_lines, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, ?, 0, 0, 0, ?)`,
  ).run(
    state.id,
    state.trigger,
    scope.mode,
    JSON.stringify(resourceIds),
    JSON.stringify(scopeNames),
    state.startedAt,
    state.total,
    state.total,
    state.sampleChannels ? 1 : 0,
    state.createdAt,
  );
}

export function setRunCounts(db, state) {
  if (state.finished) return;
  db.prepare(
    `UPDATE tvbox_check_runs
     SET total = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
         not_started = ?, request_count = ?, live_lists = ?, channels = ?, bad_lines = ?
     WHERE run_id = ?`,
  ).run(
    state.total,
    state.checked,
    state.passed,
    state.suspect,
    state.unknown,
    Math.max(0, state.total - state.checked),
    state.requestCount,
    state.liveLists,
    state.channels,
    state.badLines,
    state.id,
  );
}

export function insertCheckRow(db, result, nowIso) {
  const at = nowIso();
  const info = db
    .prepare(
      `INSERT INTO tvbox_checks
        (run_id, resource_id, resource_name, target_hash, target_type, target_name,
         host, status, reason_code, http_status, redirects, elapsed_ms, body_bytes,
         attempts, channel_count, group_count, bad_line_count, parse_status,
         trigger, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      result.runId || '',
      result.resourceId ?? null,
      result.resourceName || '',
      result.targetHash || '',
      result.targetType || 'site',
      result.targetName || '',
      result.host || '',
      result.status,
      result.reasonCode || '',
      Number(result.httpStatus) || 0,
      Number(result.redirects) || 0,
      Number(result.elapsedMs) || 0,
      Number(result.bodyBytes) || 0,
      Number(result.attempts) || 1,
      Number(result.channelCount) || 0,
      Number(result.groupCount) || 0,
      Number(result.badLineCount) || 0,
      result.parseStatus || '',
      result.trigger || 'batch',
      at,
      at,
    );
  return Number(info.lastInsertRowid);
}

export function replaceCachedChannels(db, resourceId, targetHash, runId, channels, checkedAt) {
  const limited = channels.slice(0, 100);
  const stmt = db.prepare(
    `INSERT INTO tvbox_live_channels
      (resource_id, target_hash, run_id, channel_index, channel_name, group_name,
       tvg_id, host, reachable, checked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?, ?)`,
  );
  const ids = [];
  for (const [index, channel] of limited.entries()) {
    const info = stmt.run(
      Number(resourceId),
      String(targetHash),
      String(runId || ''),
      index,
      clampText(channel.name, 120),
      clampText(channel.group, 120),
      clampText(channel.tvgId, 120),
      channel.host || '',
      checkedAt,
      checkedAt,
    );
    ids.push(Number(info.lastInsertRowid));
  }
  return ids;
}

export function getResourceChannels(db, resourceId, { now = Date.now() } = {}) {
  const cutoff = new Date(now - TVBOX_LIVE_CACHE_TTL_MS).toISOString();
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

export function latestCheckRows(db, now = Date.now(), retentionDays = 90) {
  const cutoff = new Date(now - retentionDays * 24 * 3600 * 1000).toISOString();
  return db
    .prepare(
      `SELECT c.* FROM tvbox_checks c
       JOIN (
         SELECT resource_id, target_hash, MAX(id) AS id
           FROM tvbox_checks WHERE checked_at >= ?
          GROUP BY resource_id, target_hash
       ) m ON m.id = c.id`,
    )
    .all(cutoff);
}

export function latestRunRow(db) {
  return (
    db.prepare('SELECT * FROM tvbox_check_runs ORDER BY started_at DESC LIMIT 1').get() || null
  );
}

export function purgeTvboxCheckData(db, now = Date.now()) {
  const cutoff = new Date(now - 90 * 24 * 3600 * 1000).toISOString();
  db.prepare('DELETE FROM tvbox_checks WHERE checked_at < ?').run(cutoff);
  db.prepare('DELETE FROM tvbox_live_channels WHERE checked_at < ?').run(cutoff);
  const excess = db
    .prepare(
      `SELECT run_id FROM (
         SELECT run_id, ROW_NUMBER() OVER (ORDER BY started_at DESC, run_id DESC) AS rn
         FROM tvbox_check_runs
       ) WHERE rn > 50 LIMIT 500`,
    )
    .all();
  for (const row of excess) {
    db.prepare('DELETE FROM tvbox_check_runs WHERE run_id = ?').run(row.run_id);
  }
  return { runs: excess.length };
}
