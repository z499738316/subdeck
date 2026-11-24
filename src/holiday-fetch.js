/**
 * 1.30.0 · 中国法定节假日远程拉取与缓存门面（S6-6b-3）。
 *
 * 实现整迁 src/modules/holidays/core/：常量、远程配置、刷新编排、缓存版本、
 * 清缓存、调度与测试钩子；parse/fetch/window 私有目录经 core/shared-deps.js 桥接。
 * 根文件只做 re-export，31 项导出面与 base 一致。
 */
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
  getHolidayCacheVersion,
  holidayWindowYears,
  readHolidayRemoteConfig,
  saveHolidayRemoteConfig,
  refreshHolidayWindow,
  refreshHolidayCalendar,
  listHolidayFetchStates,
  readHolidayCacheSnapshot,
  clearHolidayRemoteCache,
  startHolidayRefreshScheduler,
  stopHolidayRefreshScheduler,
  __holidayFetchTest,
} from './modules/holidays/core/index.js';
