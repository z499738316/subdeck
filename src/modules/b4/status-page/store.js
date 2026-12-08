import { formatTargetSummary } from '../../monitor-services/validation.js';

/*
 * 3.0-B4 状态页设置与公开页数据源（注入 db/crypto）。
 *
 * settings 沿用 2.10.2 键名；slug/token 密文在 B2 迁移中保留。公开页只读取
 * 启用且状态在 up/down/pending 的监控行，不读取/解密目标。
 */

export const STATUS_PAGE_KEYS = Object.freeze({
  enabled: 'monitor_status_page_enabled',
  tokenRequired: 'monitor_status_page_token_required',
  slug: 'monitor_status_page_slug',
  tokenCipher: 'monitor_status_page_token_cipher',
  tokenHint: 'monitor_status_page_token_hint',
});

export const STATUS_PAGE_PATH_PREFIX = '/status/';

function readSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function writeSetting(db, key, value) {
  if (!Object.values(STATUS_PAGE_KEYS).includes(key)) throw new Error('未知状态页设置');
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, String(value));
}

function readSettings(db) {
  return {
    enabled: readSetting(db, STATUS_PAGE_KEYS.enabled, '0') === '1',
    tokenRequired: readSetting(db, STATUS_PAGE_KEYS.tokenRequired, '0') === '1',
    slug: readSetting(db, STATUS_PAGE_KEYS.slug) || '',
    tokenCipher: readSetting(db, STATUS_PAGE_KEYS.tokenCipher) || '',
    tokenHint: readSetting(db, STATUS_PAGE_KEYS.tokenHint) || '',
  };
}

function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw error;
  }
}

function listStatusPageRows(db) {
  return db
    .prepare(
      `SELECT id, name, group_name, status, enabled, last_checked_at
         FROM service_monitors
        WHERE enabled = 1 AND status IN ('up', 'down', 'pending')
        ORDER BY id ASC`,
    )
    .all();
}

function listRecentHeartbeats(db, id, limit = 50) {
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

function parseScopeIds(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(Number).filter((id) => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function maintenanceWindowRows(db, nowMs) {
  const nowIso = new Date(nowMs).toISOString();
  const lookaheadIso = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();
  return db
    .prepare(
      `SELECT id, title, scope_type, scope_monitor_ids, scope_group, starts_at, ends_at
         FROM monitor_maintenance_windows
        WHERE ends_at > ? AND starts_at <= ?
        ORDER BY starts_at ASC, id ASC`,
    )
    .all(nowIso, lookaheadIso)
    .map((row) => ({
      id: Number(row.id),
      title: row.title,
      scopeType: row.scope_type,
      scopeMonitorIds: parseScopeIds(row.scope_monitor_ids),
      scopeGroup: row.scope_group || '',
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      startsAtMs: Date.parse(row.starts_at),
      endsAtMs: Date.parse(row.ends_at),
    }));
}

function publicEventRows(db, nowMs) {
  const cutoffIso = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
  return db
    .prepare(
      `SELECT e.id, e.title, e.status, e.scope_type, e.scope_monitor_ids, e.scope_group,
              e.updated_at, e.resolved_at,
              (SELECT u.note FROM status_page_event_updates u
                WHERE u.event_id = e.id ORDER BY u.id DESC LIMIT 1) AS latest_note,
              (SELECT u.created_at FROM status_page_event_updates u
                WHERE u.event_id = e.id ORDER BY u.id DESC LIMIT 1) AS latest_at
         FROM status_page_events e
        WHERE e.status <> 'resolved' OR (e.resolved_at IS NOT NULL AND e.resolved_at >= ?)
        ORDER BY CASE WHEN e.status = 'resolved' THEN 1 ELSE 0 END,
                 e.updated_at DESC, e.id DESC
        LIMIT 50`,
    )
    .all(cutoffIso)
    .map((row) => ({
      id: Number(row.id),
      title: row.title,
      status: row.status,
      scopeType: row.scope_type,
      scopeMonitorIds: parseScopeIds(row.scope_monitor_ids),
      scopeGroup: row.scope_group || '',
      updatedAt: row.updated_at,
      resolvedAt: row.resolved_at || null,
      latestNote: row.latest_note || '',
      latestAt: row.latest_at || row.updated_at,
    }));
}

function availabilityOf(db, id, sinceIso) {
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

export function createStatusPageStore({ db, crypto }) {
  if (!db) throw new Error('createStatusPageStore 需要 db');
  if (!crypto) throw new Error('createStatusPageStore 需要 crypto');

  const publicStore = {
    readStatusPageSettings: () => readSettings(db),
    listStatusPageRows: () => listStatusPageRows(db),
    listRecentHeartbeats: (id, limit) => listRecentHeartbeats(db, id, limit),
    availability: (id, sinceIso) => availabilityOf(db, id, sinceIso),
    listMaintenanceWindows: (nowMs) => maintenanceWindowRows(db, Number(nowMs)),
    listPublicEvents: (nowMs) => publicEventRows(db, Number(nowMs)),
    /** 目标摘要不参与公开页；保留给测试断言“不读取目标”。 */
    targetSummaryOf(row) {
      const payload = row?.target_summary_cipher;
      if (!payload || !crypto.keyPresent) return '无法解密';
      const summary = crypto.decrypt(payload);
      return summary !== null ? summary : '无法解密';
    },
  };

  return {
    readStatusPageSettings: () => readSettings(db),
    writeStatusPageSetting: (key, value) => writeSetting(db, key, value),
    withTransaction: (fn) => withTransaction(db, fn),
    listStatusPageRows: () => listStatusPageRows(db),
    listRecentHeartbeats: (id, limit) => listRecentHeartbeats(db, id, limit),
    availability: (id, sinceIso) => availabilityOf(db, id, sinceIso),
    publicStore,
    formatTargetSummary,
  };
}
