/* S4-22 C2：run/check 行写入与频道缓存替换（自 src/tvbox-checks.js 随迁，SQL 与绑定顺序零改动）。 */
import { db } from '../../../db.js';

export function insertRunRow(state, run) {
  db.prepare(
    `INSERT INTO tvbox_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out,
       interrupted, request_count, duration_ms, sample_channels, live_lists,
       channels, bad_lines, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, ?, 0, 0, 0, ?)`,
  ).run(
    state.runId,
    state.trigger,
    run.scopeMode,
    JSON.stringify(run.resourceIds || []),
    JSON.stringify(run.scopeNames || []),
    state.startedAt,
    state.total,
    state.total,
    state.sampleChannels ? 1 : 0,
    state.startedAt,
  );
}

export function setRunCounts(state) {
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
    state.runId,
  );
}

export function insertCheckRow(result, nowIso) {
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

export function replaceCachedChannels(resourceId, targetHash, runId, channels, checkedAt, deps) {
  const limited = channels.slice(0, deps.TVBOX_CHANNEL_STORE_LIMIT);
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
      deps.clampText(channel.name, 120),
      deps.clampText(channel.group, 120),
      deps.clampText(channel.tvgId, 120),
      channel.host || '',
      checkedAt,
      checkedAt,
    );
    ids.push(Number(info.lastInsertRowid));
  }
  return ids;
}
