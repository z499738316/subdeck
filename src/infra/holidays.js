import { setSetting } from '../db.js';
import {
  HOLIDAY_OVERRIDES_SETTING,
  parseBeijingTime,
  resolveHolidayDay,
  validateHolidayOverrides,
} from '../shared/ai/holidays/index.js';
import { getHolidayCacheVersion } from '../holiday-fetch.js';
import { buildHolidayCalendar } from './holiday-calendar.js';
import { describeHolidayCalendar } from './holiday-describe.js';

export { buildHolidayCalendar, readHolidayOverrides } from './holiday-calendar.js';

let calendarMemo = null;
let calendarMemoKey = '';
let calendarLocalVersion = 0;

/** 手动覆盖保存/清除后递增本地版本；远程写缓存由 holiday-fetch 递增。 */
function invalidateLocalCalendar() {
  calendarLocalVersion += 1;
}

/** 测试与内部使用：强制下次重建（不影响数据）。 */
export function invalidateHolidayCalendarCache() {
  invalidateLocalCalendar();
}

/**
 * 构建求值快照。优先级：手动覆盖 → 远程缓存（fresh/stale）→ 内置 →
 * 工作日回退由 resolveHolidayDay 处理。只读本地 DB，绝不发起网络请求。
 * 同版本内复用对象；任何缓存/覆盖变更都会递增版本触发重建。
 */
export function loadHolidayCalendar() {
  const key = `${getHolidayCacheVersion()}:${calendarLocalVersion}`;
  if (calendarMemo && calendarMemoKey === key) return calendarMemo;
  calendarMemo = buildHolidayCalendar();
  calendarMemoKey = key;
  return calendarMemo;
}

/** 解析请求时间并返回北京时间 + 节假日判定，供表达式变量构造复用。 */
export function resolveRequestDay(createdAt, calendar = loadHolidayCalendar()) {
  const parts = parseBeijingTime(createdAt);
  return { parts, ...resolveHolidayDay(calendar, parts) };
}

/** 保存覆盖表；空字符串表示清除覆盖（等同于恢复内置）。非法输入不改旧值。 */
export function saveHolidayOverrides(rawText) {
  const text = String(rawText == null ? '' : rawText).trim();
  if (!text) {
    setSetting(HOLIDAY_OVERRIDES_SETTING, '');
    invalidateLocalCalendar();
    return { ok: true, ...describeHolidayCalendar() };
  }
  const result = validateHolidayOverrides(text);
  if (!result.ok) return { ok: false, errors: result.errors, warnings: result.warnings };
  const canonical = JSON.stringify(result.value, null, 2);
  setSetting(HOLIDAY_OVERRIDES_SETTING, canonical);
  invalidateLocalCalendar();
  return { ok: true, ...describeHolidayCalendar(), warnings: result.warnings };
}

export function resetHolidayOverrides() {
  setSetting(HOLIDAY_OVERRIDES_SETTING, '');
  invalidateLocalCalendar();
  return describeHolidayCalendar();
}

export { describeHolidayCalendar } from './holiday-describe.js';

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
} from '../shared/ai/holidays/index.js';
