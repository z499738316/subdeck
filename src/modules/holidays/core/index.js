/*
 * 节假日远程拉取/缓存旧门面（B3a 参数化后）：规则实现由 service-factory.js
 * 唯一提供；本文件用旧 db/settings 绑定默认实例，并保留后台调度与
 * __holidayFetchTest 的旧导出面。
 */
import { db, getSetting, setSetting } from '../../../db.js';
import { createHolidayFetchService } from './service.js';
import { HOLIDAY_LAST_MANUAL_SETTING } from '../constants.js';

export {
  HOLIDAY_PRIMARY_SOURCE,
  HOLIDAY_BACKUP_SOURCE,
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_BACKUP_HOST,
  HOLIDAY_FETCH_TIMEOUT_MS,
  HOLIDAY_MAX_BYTES,
  HOLIDAY_MAX_REDIRECTS,
  HOLIDAY_REFRESH_HOURS_DEFAULT,
  HOLIDAY_REFRESH_HOURS_MIN,
  HOLIDAY_REFRESH_HOURS_MAX,
  HOLIDAY_MANUAL_COOLDOWN_MS,
  HOLIDAY_REFRESH_TOTAL_MS,
  HOLIDAY_RETRY_MS,
  HOLIDAY_WINDOW_BEFORE,
  HOLIDAY_WINDOW_AFTER,
  HOLIDAY_REMOTE_ENABLED_SETTING,
  HOLIDAY_REFRESH_HOURS_SETTING,
  HOLIDAY_LAST_MANUAL_SETTING,
  HOLIDAY_UA,
} from '../constants.js';

const service = createHolidayFetchService({ db, getSetting, setSetting });

let schedulerStarted = false;
let initialTimer = null;
let intervalTimer = null;

export function getHolidayCacheVersion() {
  return service.getHolidayCacheVersion();
}
export function holidayWindowYears(now = Date.now()) {
  return service.holidayWindowYears(now);
}
export function readHolidayRemoteConfig() {
  return service.readHolidayRemoteConfig();
}
export function saveHolidayRemoteConfig(input = {}) {
  return service.saveHolidayRemoteConfig(input);
}

export function refreshHolidayWindow(options = {}) {
  return service.refreshHolidayWindow(options);
}

export function refreshHolidayCalendar(options = {}) {
  return service.refreshHolidayCalendar(options);
}
export function listHolidayFetchStates() {
  return service.listHolidayFetchStates();
}
export function readHolidayCacheSnapshot(options = {}) {
  return service.readHolidayCacheSnapshot(options);
}
export function clearHolidayRemoteCache() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM holiday_cache').get();
  db.exec('DELETE FROM holiday_cache; DELETE FROM holiday_fetch_state;');
  setSetting(HOLIDAY_LAST_MANUAL_SETTING, '');
  service.notifyCacheCleared();
  return { clearedYears: Number(count) || 0 };
}

export function startHolidayRefreshScheduler() {
  if (schedulerStarted) return;
  // 测试/离线环境显式关闭调度，避免单元测试向外部 host 发请求。
  if (process.env.SUB_DECK_HOLIDAY_SCHEDULER === '0') return;
  schedulerStarted = true;
  initialTimer = setTimeout(() => {
    initialTimer = null;
    void service.autoRefreshTick();
  }, 5_000);
  initialTimer.unref?.();
  intervalTimer = setInterval(() => {
    void service.autoRefreshTick();
  }, 60_000);
  intervalTimer.unref?.();
}

export function stopHolidayRefreshScheduler() {
  if (initialTimer) clearTimeout(initialTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  initialTimer = null;
  intervalTimer = null;
  schedulerStarted = false;
}

export const __holidayFetchTest = {
  parseDateText: service.__test.parseDateText,
  validateFetchedDocument: service.__test.validateFetchedDocument,
  sourceUrls: service.__test.sourceUrls,
  autoRefreshTick: (now = Date.now(), logger = undefined) => service.autoRefreshTick(now, logger),
  resetState: service.resetRefreshState,
};
