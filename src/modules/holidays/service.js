/*
 * 节假日旧门面（B3a 参数化后）：求值/覆盖规则由 calendar-service.js 唯一实现；
 * 本文件用旧 db 与旧 holiday-fetch 绑定默认实例，导出面与行为保持不变。
 */
import { getSetting, setSetting } from '../../db.js';
import {
  getHolidayCacheVersion,
  holidayWindowYears,
  listHolidayFetchStates,
  readHolidayCacheSnapshot,
  readHolidayRemoteConfig,
} from '../../holiday-fetch.js';
import { createHolidayCalendarAccess } from './calendar.js';
import { createHolidayDescriber } from './describe.js';
import { createHolidayCalendarService } from './calendar-service.js';

const calendarAccess = createHolidayCalendarAccess({ getSetting, readHolidayCacheSnapshot });
const describer = createHolidayDescriber({
  readHolidayOverrides: calendarAccess.readHolidayOverrides,
  buildHolidayCalendar: calendarAccess.buildHolidayCalendar,
  readHolidayRemoteConfig,
  listHolidayFetchStates,
  holidayWindowYears,
});
const service = createHolidayCalendarService({
  getSetting,
  setSetting,
  calendarAccess,
  describer,
  getHolidayCacheVersion,
});

export const {
  describeHolidayCalendar,
  loadHolidayCalendar,
  resolveRequestDay,
  saveHolidayOverrides,
  resetHolidayOverrides,
  invalidateHolidayCalendarCache,
  readHolidayOverrides,
  buildHolidayCalendar,
} = service;

export {
  BUILTIN_HOLIDAYS,
  BUILTIN_HOLIDAY_CALENDAR,
  BUILTIN_HOLIDAY_SOURCE,
  BUILTIN_HOLIDAY_VERSION,
  BUILTIN_HOLIDAY_YEARS,
  HOLIDAY_MAX_DATES_PER_KIND,
  HOLIDAY_MAX_YEARS,
  HOLIDAY_OVERRIDES_SETTING,
  HOLIDAY_OVERRIDE_MAX_BYTES,
  formatBeijingMinute,
  parseBeijingTime,
  resolveHolidayDay,
  validateHolidayOverrides,
} from '../../shared/ai/holidays/index.js';
