/* B3c 体检设置读取：键名/默认值/解析规则与 settings/core/read-helpers 一致（复制纯逻辑）。 */
import { getSetting } from './repository.js';

const CHECK_INTERVAL_HOURS = [6, 12, 24];
const CHECK_FLOW_THRESHOLD_DEFAULT = 80;
const CHECK_EXPIRE_DAYS_DEFAULT = 7;
const BOOK_SOURCE_CHECK_INTERVAL_HOURS = [24, 72, 168];
const BOOK_SOURCE_CHECK_INTERVAL_DEFAULT = 24;

function parseBoundedInt(raw, min, max) {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function readBooleanSetting(raw, fallback) {
  const value = String(raw ?? '').trim();
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return fallback;
}

export function readCheckSettings(db) {
  const rawInterval = parseBoundedInt(
    getSetting(db, 'subscription_check_interval_hours', ''),
    1,
    168,
  );
  return {
    autoEnabled: readBooleanSetting(getSetting(db, 'subscription_check_auto', ''), true),
    intervalHours: CHECK_INTERVAL_HOURS.includes(rawInterval) ? rawInterval : 6,
    flowThreshold:
      parseBoundedInt(getSetting(db, 'subscription_check_flow_threshold', ''), 50, 95) ??
      CHECK_FLOW_THRESHOLD_DEFAULT,
    expireDays:
      parseBoundedInt(getSetting(db, 'subscription_check_expire_days', ''), 1, 30) ??
      CHECK_EXPIRE_DAYS_DEFAULT,
  };
}

export function readBookSourceCheckSettings(db) {
  const rawInterval = parseBoundedInt(
    getSetting(db, 'book_source_check_interval_hours', ''),
    1,
    168,
  );
  return {
    bookSourceCheckAutoEnabled: readBooleanSetting(
      getSetting(db, 'book_source_check_auto', ''),
      false,
    ),
    bookSourceCheckIntervalHours: BOOK_SOURCE_CHECK_INTERVAL_HOURS.includes(rawInterval)
      ? rawInterval
      : BOOK_SOURCE_CHECK_INTERVAL_DEFAULT,
  };
}

export function readAiBudgetEnforcement(db) {
  return getSetting(db, 'ai_budget_enforcement', '1') !== '0';
}
