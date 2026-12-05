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

export const STATUS_PAGE_PATH_PREFIX = '/status-page/';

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
