import { formatTargetSummary } from '../../monitor-services/validation.js';

/*
 * 3.0-B4 服务监控存取层（注入 db/crypto）。
 *
 * 目标与摘要整体解密后才可用于视图；解密失败时摘要降级为「无法解密」，
 * 完整目标只允许 reveal 端点返回。心跳 30 天保留由 B7 接线，本批只读写。
 */

export const HEARTBEAT_RETENTION_DAYS = 30;

const UPDATABLE_COLUMNS = new Set([
  'name',
  'name_key',
  'type',
  'group_name',
  'target_cipher',
  'target_summary_cipher',
  'method',
  'expected_status',
  'interval_seconds',
  'timeout_seconds',
  'retries',
  'notify_enabled',
  'enabled',
  'status',
  'last_checked_at',
  'last_up_at',
  'last_down_at',
  'last_response_ms',
  'last_error_type',
  'last_http_status',
  'cert_expires_at',
  'last_redirects',
  'last_attempts',
  'last_notified_status',
  'last_notified_at',
  'last_notify_result',
  'last_notify_detail',
  'target_version',
  'assertions_json',
  'last_failure_reason',
  'updated_at',
]);

function inTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function listMonitorRows(db) {
  return db.prepare('SELECT * FROM service_monitors ORDER BY id ASC').all();
}

export function listEnabledMonitorRows(db) {
  return db.prepare('SELECT * FROM service_monitors WHERE enabled = 1 ORDER BY id ASC').all();
}

export function getMonitorRow(db, id) {
  return db.prepare('SELECT * FROM service_monitors WHERE id = ?').get(Number(id)) || null;
}

export function findMonitorByNameKey(db, nameKey) {
  return (
    db.prepare('SELECT * FROM service_monitors WHERE name_key = ?').get(String(nameKey)) || null
  );
}

export function countMonitors(db) {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM service_monitors').get().count);
}

export function insertMonitorRow(db, row) {
  const info = db
    .prepare(
      `INSERT INTO service_monitors
        (name, name_key, type, group_name, target_cipher, target_summary_cipher,
         method, expected_status, interval_seconds, timeout_seconds, retries,
         notify_enabled, enabled, status, target_version, assertions_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.name,
      row.nameKey,
      row.type,
      row.group,
      row.targetCipher,
      row.targetSummaryCipher,
      row.method,
      row.expectedStatus,
      row.intervalSeconds,
      row.timeoutSeconds,
      row.retries,
      row.notifyEnabled ? 1 : 0,
      row.enabled ? 1 : 0,
      row.status,
      row.targetVersion,
      row.assertionsJson || '{}',
      row.nowIso,
      row.nowIso,
    );
  return Number(info.lastInsertRowid);
}

export function updateMonitorRow(db, id, fields) {
  const entries = Object.entries(fields).filter(
    ([key, value]) => UPDATABLE_COLUMNS.has(key) && value !== undefined,
  );
  if (entries.length === 0) return;
  const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
  db.prepare(`UPDATE service_monitors SET ${assignments} WHERE id = ?`).run(
    ...entries.map(([, value]) => value),
    Number(id),
  );
}

export function deleteMonitorRow(db, id) {
  return inTransaction(db, () => {
    db.prepare('DELETE FROM service_heartbeats WHERE monitor_id = ?').run(Number(id));
    db.prepare('DELETE FROM monitor_maintenance_notify_state WHERE monitor_id = ?').run(Number(id));
    const info = db.prepare('DELETE FROM service_monitors WHERE id = ?').run(Number(id));
    return Number(info.changes) > 0;
  });
}

export function clearHeartbeats(db, id) {
  db.prepare('DELETE FROM service_heartbeats WHERE monitor_id = ?').run(Number(id));
}

export function listRecentHeartbeats(db, id, limit = 50) {
  const rows = db
    .prepare(
      `SELECT status, checked_at, response_ms, attempts, error_type, http_status
         FROM service_heartbeats
        WHERE monitor_id = ?
        ORDER BY checked_at DESC, id DESC
        LIMIT ?`,
    )
    .all(Number(id), Number(limit));
  return rows.reverse().map((row) => ({
    status: row.status,
    checkedAt: row.checked_at,
    responseMs: row.response_ms === null ? null : Number(row.response_ms),
    attempts: Number(row.attempts),
    errorType: row.error_type || '',
    httpStatus: Number(row.http_status) || 0,
  }));
}

export function availabilityOf(db, id, sinceIso) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'up' THEN 1 ELSE 0 END) AS up
         FROM service_heartbeats
        WHERE monitor_id = ? AND checked_at >= ?`,
    )
    .get(Number(id), String(sinceIso));
  const total = Number(row?.total) || 0;
  if (total === 0) return null;
  return Math.round((Number(row.up) / total) * 10000) / 100;
}

export function chartSeries(db, id, nowMs, { hours = 24, bucketMs = 5 * 60_000 } = {}) {
  const sinceIso = new Date(Number(nowMs) - hours * 3600_000).toISOString();
  const rows = db
    .prepare(
      `SELECT checked_at, response_ms
         FROM service_heartbeats
        WHERE monitor_id = ? AND status = 'up' AND checked_at >= ? AND response_ms IS NOT NULL
        ORDER BY checked_at ASC`,
    )
    .all(Number(id), sinceIso);
  const buckets = new Map();
  for (const row of rows) {
    const time = Date.parse(row.checked_at);
    if (!Number.isFinite(time)) continue;
    const bucket = Math.floor(time / bucketMs) * bucketMs;
    const entry = buckets.get(bucket) || { total: 0, count: 0 };
    entry.total += Number(row.response_ms);
    entry.count += 1;
    buckets.set(bucket, entry);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([at, entry]) => ({ at, ms: Math.round(entry.total / entry.count) }));
}

export function setMonitorEnabled(db, id, enabled, { status, nowIso }) {
  const fields = { enabled: enabled ? 1 : 0, status, updated_at: nowIso };
  if (enabled) fields.last_checked_at = null;
  updateMonitorRow(db, id, fields);
}

export function replaceMonitorTarget(
  db,
  id,
  { type, targetCipher, targetSummaryCipher, nowIso, clearAssertions = false },
) {
  db.prepare('DELETE FROM service_heartbeats WHERE monitor_id = ?').run(Number(id));
  db.prepare(
    `UPDATE service_monitors SET
       type = ?, target_cipher = ?, target_summary_cipher = ?, status = 'pending',
       last_checked_at = NULL, last_up_at = NULL, last_down_at = NULL, last_response_ms = NULL,
       last_error_type = '', last_http_status = 0, cert_expires_at = NULL, last_redirects = 0,
       last_attempts = 0, last_notified_status = '', last_notified_at = NULL,
       last_notify_result = '', last_notify_detail = '',
       last_failure_reason = '',
       assertions_json = CASE WHEN ? THEN '{}' ELSE assertions_json END,
       target_version = target_version + 1, updated_at = ?
     WHERE id = ?`,
  ).run(
    String(type),
    targetCipher,
    targetSummaryCipher,
    clearAssertions ? 1 : 0,
    nowIso,
    Number(id),
  );
}

export function replaceMonitorTargetTx(
  db,
  id,
  { type, targetCipher, targetSummaryCipher, nowIso },
) {
  return inTransaction(db, () =>
    replaceMonitorTarget(db, id, { type, targetCipher, targetSummaryCipher, nowIso }),
  );
}

function safeDecrypt(crypto, payload) {
  if (!payload || !crypto.keyPresent) return null;
  return crypto.decrypt(payload);
}

export function decryptMonitorTarget(crypto, row) {
  return safeDecrypt(crypto, row?.target_cipher);
}

export function decryptMonitorSummary(crypto, row) {
  return safeDecrypt(crypto, row?.target_summary_cipher);
}

export function targetSummaryOf(crypto, row) {
  const summary = decryptMonitorSummary(crypto, row);
  if (summary !== null) return summary;
  const target = decryptMonitorTarget(crypto, row);
  if (target !== null) return formatTargetSummary(row.type, target);
  return '无法解密';
}

export function listStatusPageRows(db) {
  return db
    .prepare(
      `SELECT id, name, group_name, status, enabled, last_checked_at
         FROM service_monitors
        WHERE enabled = 1 AND status IN ('up', 'down', 'pending')
        ORDER BY id ASC`,
    )
    .all();
}

export function countHeartbeats(db, monitorId) {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS count FROM service_heartbeats WHERE monitor_id = ?')
      .get(Number(monitorId)).count,
  );
}

/** 3.0 只读：是否存在启用且订阅 service_down/service_recovered 的通知渠道。 */
export function hasServiceDownChannel(db) {
  const rows = db.prepare('SELECT events FROM notification_channels WHERE enabled = 1').all();
  for (const row of rows) {
    try {
      const events = JSON.parse(row.events);
      if (
        Array.isArray(events) &&
        (events.includes('service_down') || events.includes('service_recovered'))
      ) {
        return true;
      }
    } catch {
      /* 忽略损坏 JSON；不因此放大 notifyMissing */
    }
  }
  return false;
}

export function createMonitorStore({ db, crypto }) {
  if (!db) throw new Error('createMonitorStore 需要 db');
  if (!crypto) throw new Error('createMonitorStore 需要 crypto');
  return {
    listMonitorRows: () => listMonitorRows(db),
    listEnabledMonitorRows: () => listEnabledMonitorRows(db),
    getMonitorRow: (id) => getMonitorRow(db, id),
    findMonitorByNameKey: (nameKey) => findMonitorByNameKey(db, nameKey),
    countMonitors: () => countMonitors(db),
    insertMonitorRow: (row) => insertMonitorRow(db, row),
    updateMonitorRow: (id, fields) => updateMonitorRow(db, id, fields),
    deleteMonitorRow: (id) => deleteMonitorRow(db, id),
    clearHeartbeats: (id) => clearHeartbeats(db, id),
    listRecentHeartbeats: (id, limit) => listRecentHeartbeats(db, id, limit),
    availability: (id, sinceIso) => availabilityOf(db, id, sinceIso),
    chartSeries: (id, nowMs, options) => chartSeries(db, id, nowMs, options),
    setMonitorEnabled: (id, enabled, options) => setMonitorEnabled(db, id, enabled, options),
    withTransaction: (fn) => inTransaction(db, fn),
    replaceMonitorTarget: (id, input) => replaceMonitorTarget(db, id, input),
    replaceMonitorTargetTx: (id, input) => replaceMonitorTargetTx(db, id, input),
    decryptMonitorTarget: (row) => decryptMonitorTarget(crypto, row),
    decryptMonitorSummary: (row) => decryptMonitorSummary(crypto, row),
    targetSummaryOf: (row) => targetSummaryOf(crypto, row),
    listStatusPageRows: () => listStatusPageRows(db),
    countHeartbeats: (monitorId) => countHeartbeats(db, monitorId),
    hasServiceDownChannel: () => hasServiceDownChannel(db),
  };
}
