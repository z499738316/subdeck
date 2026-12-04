/* B3b 设置读取（只读 settings 键值表，不 import 旧 settings 门面）。 */
export function readSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
  return row ? row.value : fallback;
}

function boundedInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) return fallback;
  return number;
}

/** 版本保留策略（与 2.x 设置键一致）。 */
export function readVersionRetention(db) {
  return {
    count: boundedInt(readSetting(db, 'version_retention_count', ''), 1, 1000, 50),
    days: boundedInt(readSetting(db, 'version_retention_days', ''), 1, 3650, 180),
  };
}

/** 通知投递保留天数（固定 30 天，与通知域常量一致）。 */
export const NOTIFICATION_RETENTION_DAYS = 30;
