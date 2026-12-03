/*
 * 服务监控数据访问（service_monitors / service_heartbeats / settings）。
 *
 * 目标与摘要都整体加密保存，DB 无明文；解密前先确认 secret.key 存在，
 * 缺 key 时列表摘要降级为「无法解密」、查看完整目标返回 503（R-30）。
 * 心跳 30 天保留，清理按批删除；删除监控与心跳同事务。
 */
import { db, getSetting, setSetting } from '../../db.js';
import {
  assertSecretKeyAvailable,
  decryptSecret,
  encryptSecret,
  secretKeyExists,
} from '../../infra/crypto.js';
import { formatTargetSummary } from './validation.js';

export const HEARTBEAT_RETENTION_DAYS = 30;
export const STATUS_PAGE_KEYS = Object.freeze({
  enabled: 'monitor_status_page_enabled',
  tokenRequired: 'monitor_status_page_token_required',
  slug: 'monitor_status_page_slug',
  tokenCipher: 'monitor_status_page_token_cipher',
  tokenHint: 'monitor_status_page_token_hint',
});

export function listMonitorRows() {
  return db.prepare('SELECT * FROM service_monitors ORDER BY id ASC').all();
}
export function getMonitorRow(id) {
  return db.prepare('SELECT * FROM service_monitors WHERE id = ?').get(Number(id)) || null;
}
export function findMonitorByNameKey(nameKey) {
  return (
    db.prepare('SELECT * FROM service_monitors WHERE name_key = ?').get(String(nameKey)) || null
  );
}
export function countMonitors() {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM service_monitors').get().count);
}
export function listEnabledMonitorRows() {
  return db.prepare('SELECT * FROM service_monitors WHERE enabled = 1 ORDER BY id ASC').all();
}
export function insertMonitorRow(row) {
  const info = db
    .prepare(
      `INSERT INTO service_monitors
        (name, name_key, type, group_name, target_cipher, target_summary_cipher,
         method, expected_status, interval_seconds, timeout_seconds, retries,
         notify_enabled, enabled, status, target_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      row.nowIso,
      row.nowIso,
    );
  return Number(info.lastInsertRowid);
}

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
  'updated_at',
]);

/** 按列白名单更新监控项（字段名由调用方给出，值原样写入）。 */
export function updateMonitorRow(id, fields) {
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

function inTransaction(fn) {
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

/** 删除监控项：同一事务删除心跳与监控行；返回是否删除。 */
export function deleteMonitorRow(id) {
  return inTransaction(() => {
    db.prepare('DELETE FROM service_heartbeats WHERE monitor_id = ?').run(Number(id));
    const info = db.prepare('DELETE FROM service_monitors WHERE id = ?').run(Number(id));
    return Number(info.changes) > 0;
  });
}

export function clearHeartbeats(id) {
  db.prepare('DELETE FROM service_heartbeats WHERE monitor_id = ?').run(Number(id));
}

export function listRecentHeartbeats(id, limit = 50) {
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

/** 滚动窗口可用率：up/(up+down)，两位小数；无心跳返回 null。 */
export function availability(id, sinceIso) {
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

/** 最近 24 小时、5 分钟桶；仅成功心跳参与桶内平均，缺失桶不返回。 */
export function chartSeries(id, nowMs, { hours = 24, bucketMs = 5 * 60_000 } = {}) {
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

/** 删除早于 cutoff 的心跳（每批 limit 条），返回删除总数。 */
export function deleteOldHeartbeats(cutoffIso, { batchSize = 1000, maxBatches = 50 } = {}) {
  let removed = 0;
  for (let index = 0; index < maxBatches; index += 1) {
    const info = db
      .prepare(
        `DELETE FROM service_heartbeats
          WHERE id IN (
            SELECT id FROM service_heartbeats WHERE checked_at < ? LIMIT ?
          )`,
      )
      .run(String(cutoffIso), Number(batchSize));
    const changes = Number(info.changes) || 0;
    removed += changes;
    if (changes < batchSize) break;
  }
  return removed;
}

/**
 * 探测结果落库：在同一事务里复核 monitor 仍存在、启用且 target_version 未变；
 * 否则丢弃（暂停/删除/改目标后的在途结果不写心跳、不通知）。
 */
export function applyProbeResult(input) {
  return inTransaction(() => {
    const row = db
      .prepare('SELECT * FROM service_monitors WHERE id = ?')
      .get(Number(input.monitorId));
    if (!row || !row.enabled || Number(row.target_version) !== Number(input.targetVersion)) {
      return { applied: false };
    }
    const prevStatus = String(row.status);
    db.prepare(
      `INSERT INTO service_heartbeats
        (monitor_id, status, checked_at, response_ms, attempts, error_type,
         http_status, cert_expires_at, redirects)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      Number(input.monitorId),
      input.status,
      input.checkedAt,
      input.responseMs === null || input.responseMs === undefined ? null : Number(input.responseMs),
      Number(input.attempts) || 1,
      String(input.errorType || ''),
      Number(input.httpStatus) || 0,
      input.certExpiresAt || null,
      Number(input.redirects) || 0,
    );
    db.prepare(
      `UPDATE service_monitors SET
         status = ?, last_checked_at = ?, last_response_ms = ?, last_error_type = ?,
         last_http_status = ?, cert_expires_at = ?, last_redirects = ?, last_attempts = ?,
         last_up_at = CASE WHEN ? = 'up' THEN ? ELSE last_up_at END,
         last_down_at = CASE WHEN ? = 'down' THEN ? ELSE last_down_at END,
         updated_at = ?
       WHERE id = ?`,
    ).run(
      input.status,
      input.checkedAt,
      input.responseMs === null || input.responseMs === undefined ? null : Number(input.responseMs),
      String(input.errorType || ''),
      Number(input.httpStatus) || 0,
      input.certExpiresAt || null,
      Number(input.redirects) || 0,
      Number(input.attempts) || 1,
      input.status,
      input.checkedAt,
      input.status,
      input.checkedAt,
      input.checkedAt,
      Number(input.monitorId),
    );
    return {
      applied: true,
      prevStatus,
      monitor: db
        .prepare('SELECT * FROM service_monitors WHERE id = ?')
        .get(Number(input.monitorId)),
    };
  });
}

/** Ping 能力不可用：标记 unsupported，不写心跳、不通知；已是 unsupported 时跳过。 */
export function markMonitorUnsupported(id, nowIso) {
  const row = getMonitorRow(id);
  if (!row || !row.enabled || row.status === 'unsupported') return false;
  updateMonitorRow(id, { status: 'unsupported', updated_at: nowIso });
  return true;
}

export function setMonitorEnabled(id, enabled, { status, nowIso }) {
  const fields = { enabled: enabled ? 1 : 0, status, updated_at: nowIso };
  if (enabled) fields.last_checked_at = null;
  updateMonitorRow(id, fields);
}

/** 编辑类型/目标：同一事务清空心跳、重置 pending、target_version+1。 */
export function replaceMonitorTargetTx(id, { type, targetCipher, targetSummaryCipher, nowIso }) {
  return inTransaction(() => {
    db.prepare('DELETE FROM service_heartbeats WHERE monitor_id = ?').run(Number(id));
    db.prepare(
      `UPDATE service_monitors SET
         type = ?, target_cipher = ?, target_summary_cipher = ?, status = 'pending',
         last_checked_at = NULL, last_up_at = NULL, last_down_at = NULL, last_response_ms = NULL,
         last_error_type = '', last_http_status = 0, cert_expires_at = NULL, last_redirects = 0,
         last_attempts = 0, last_notified_status = '', last_notified_at = NULL,
         last_notify_result = '', last_notify_detail = '',
         target_version = target_version + 1, updated_at = ?
       WHERE id = ?`,
    ).run(String(type), targetCipher, targetSummaryCipher, nowIso, Number(id));
  });
}

export function updateNotifyState(id, fields) {
  const map = {
    lastNotifiedStatus: 'last_notified_status',
    lastNotifiedAt: 'last_notified_at',
    lastNotifyResult: 'last_notify_result',
    lastNotifyDetail: 'last_notify_detail',
  };
  const columns = {};
  for (const [key, column] of Object.entries(map)) {
    if (fields[key] !== undefined) columns[column] = fields[key];
  }
  if (Object.keys(columns).length > 0) updateMonitorRow(id, columns);
}

function safeDecrypt(payload) {
  if (!payload) return null;
  try {
    assertSecretKeyAvailable();
    return decryptSecret(payload);
  } catch {
    return null;
  }
}

export function encryptTargetFields(target, summary) {
  return {
    targetCipher: encryptSecret(String(target)),
    targetSummaryCipher: encryptSecret(String(summary)),
  };
}

/** 新目标加密前确认：缺 key 且已有密文时不得静默生成新 key（R-30）。 */
export function canEncryptNewTarget() {
  if (secretKeyExists()) return true;
  return countMonitors() === 0;
}

export function decryptMonitorTarget(row) {
  return safeDecrypt(row?.target_cipher);
}

export function decryptMonitorSummary(row) {
  return safeDecrypt(row?.target_summary_cipher);
}

/** 列表摘要：解密失败返回「无法解密」（不 500、不回显密文）。 */
export function targetSummaryOf(row) {
  const summary = decryptMonitorSummary(row);
  if (summary !== null) return summary;
  const target = decryptMonitorTarget(row);
  if (target !== null) return formatTargetSummary(row.type, target);
  return '无法解密';
}

export function listStatusPageRows() {
  return db
    .prepare(
      `SELECT id, name, group_name, status, enabled, last_checked_at
         FROM service_monitors
        WHERE enabled = 1 AND status IN ('up', 'down', 'pending')
        ORDER BY id ASC`,
    )
    .all();
}

export function readStatusPageSettings() {
  return {
    enabled: getSetting(STATUS_PAGE_KEYS.enabled, '0') === '1',
    tokenRequired: getSetting(STATUS_PAGE_KEYS.tokenRequired, '0') === '1',
    slug: getSetting(STATUS_PAGE_KEYS.slug, '') || '',
    tokenCipher: getSetting(STATUS_PAGE_KEYS.tokenCipher, '') || '',
    tokenHint: getSetting(STATUS_PAGE_KEYS.tokenHint, '') || '',
  };
}

export function writeStatusPageSetting(key, value) {
  if (!Object.values(STATUS_PAGE_KEYS).includes(key)) throw new Error('未知状态页设置');
  setSetting(key, String(value));
}
