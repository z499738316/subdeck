const HOLIDAY_CONSTANTS = [
  'HOLIDAY_PRIMARY_SOURCE',
  'HOLIDAY_BACKUP_SOURCE',
  'HOLIDAY_PRIMARY_HOSTS',
  'HOLIDAY_BACKUP_HOST',
  'HOLIDAY_FETCH_TIMEOUT_MS',
  'HOLIDAY_MAX_BYTES',
  'HOLIDAY_MAX_REDIRECTS',
  'HOLIDAY_REFRESH_HOURS_DEFAULT',
  'HOLIDAY_REFRESH_HOURS_MIN',
  'HOLIDAY_REFRESH_HOURS_MAX',
  'HOLIDAY_MANUAL_COOLDOWN_MS',
  'HOLIDAY_REFRESH_TOTAL_MS',
  'HOLIDAY_RETRY_MS',
  'HOLIDAY_WINDOW_BEFORE',
  'HOLIDAY_WINDOW_AFTER',
  'HOLIDAY_REMOTE_ENABLED_SETTING',
  'HOLIDAY_REFRESH_HOURS_SETTING',
  'HOLIDAY_LAST_MANUAL_SETTING',
  'HOLIDAY_UA',
];

const HOLIDAY_FUNCTIONS = [
  'getHolidayCacheVersion',
  'holidayWindowYears',
  'readHolidayRemoteConfig',
  'saveHolidayRemoteConfig',
  'refreshHolidayWindow',
  'refreshHolidayCalendar',
  'readHolidayCacheSnapshot',
  'listHolidayFetchStates',
  'clearHolidayRemoteCache',
  'startHolidayRefreshScheduler',
  'stopHolidayRefreshScheduler',
];

export function projectHolidayContract(namespace) {
  const constants = HOLIDAY_CONSTANTS.map((name) => ({
    name,
    type: typeof namespace[name],
    value: namespace[name],
  }));
  const functions = HOLIDAY_FUNCTIONS.map((name) => ({
    name,
    type: typeof namespace[name],
    length: namespace[name].length,
  }));
  const hook = namespace.__holidayFetchTest;
  return {
    exportNames: Object.keys(namespace),
    constants,
    functions,
    testHook: {
      type: typeof hook,
      keys: Object.keys(hook),
      members: Object.keys(hook).map((name) => ({
        name,
        type: typeof hook[name],
        length: hook[name].length,
      })),
    },
  };
}
