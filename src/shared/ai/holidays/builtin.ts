import type { AiHolidayCalendar, AiHolidayCalendarYear } from '../../../types/ai.js';
import { dateFromString, formatDateParts } from './dates.js';

export const BUILTIN_HOLIDAY_VERSION = 'builtin-2026-2027.1';
export const BUILTIN_HOLIDAY_SOURCE = '国务院办公厅';
export const HOLIDAY_OVERRIDES_SETTING = 'ai_holiday_overrides';
/*
 * 覆盖数据上限分两层，口径必须成对使用：
 * - HOLIDAY_OVERRIDE_MAX_BYTES：旧门面/默认（source 数据与旧 HTTP）校验上限，保持 64KiB；
 * - HOLIDAY_OVERRIDE_STORE_MAX_BYTES：3.0 覆盖保存与读取共用上限 256KiB；
 * 保存端会把归一化（2 空格缩进）后的存储文本再按同一上限校验，保证写进去的数据
 * 一定能被读取路径校验通过。
 */
export const HOLIDAY_OVERRIDE_MAX_BYTES = 64 * 1024;
export const HOLIDAY_OVERRIDE_STORE_MAX_BYTES = 256 * 1024;
export const HOLIDAY_MAX_YEARS = 20;
export const HOLIDAY_MAX_DATES_PER_KIND = 400;

/** 内置年份配置：holidays 为闭区间起止日期，workdays 为调休补班日期。 */
type BuiltinHolidayYear = { holidays: string[]; workdays: string[] };

const BUILTIN_YEAR_RANGES: Record<
  string,
  { holidays: Array<[string, string]>; workdays: string[] }
> = {
  2026: {
    holidays: [
      ['2026-01-01', '2026-01-03'],
      ['2026-02-15', '2026-02-23'],
      ['2026-04-04', '2026-04-06'],
      ['2026-05-01', '2026-05-05'],
      ['2026-06-19', '2026-06-21'],
      ['2026-09-25', '2026-09-27'],
      ['2026-10-01', '2026-10-07'],
    ],
    workdays: ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10'],
  },
  2027: {
    holidays: [
      ['2027-01-01', '2027-01-03'],
      ['2027-02-05', '2027-02-13'],
      ['2027-04-03', '2027-04-05'],
      ['2027-05-01', '2027-05-05'],
      ['2027-06-09', '2027-06-09'],
      ['2027-09-15', '2027-09-15'],
      ['2027-10-01', '2027-10-07'],
    ],
    workdays: ['2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09'],
  },
};

function expandRange(start: string, end: string): string[] {
  const from = dateFromString(start);
  const to = dateFromString(end);
  if (!from || !to) return [];
  const out: string[] = [];
  const cursor = new Date(Date.UTC(from.year, from.month - 1, from.day));
  const last = Date.UTC(to.year, to.month - 1, to.day);
  while (cursor.getTime() <= last) {
    out.push(
      formatDateParts(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate()),
    );
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function buildBuiltinYears(): Record<string, BuiltinHolidayYear> {
  const years: Record<string, BuiltinHolidayYear> = {};
  for (const [yearText, config] of Object.entries(BUILTIN_YEAR_RANGES)) {
    const holidays: string[] = [];
    for (const [start, end] of config.holidays) holidays.push(...expandRange(start, end));
    years[yearText] = {
      holidays: [...new Set(holidays)].sort(),
      workdays: [...new Set(config.workdays)].sort(),
    };
  }
  return years;
}

export const BUILTIN_HOLIDAYS = buildBuiltinYears();
export const BUILTIN_HOLIDAY_YEARS = Object.keys(BUILTIN_HOLIDAYS)
  .map(Number)
  .sort((a, b) => a - b);

export const BUILTIN_SETS = new Map<number, AiHolidayCalendarYear>(
  Object.entries(BUILTIN_HOLIDAYS).map(([year, value]): [number, AiHolidayCalendarYear] => [
    Number(year),
    {
      holidays: new Set(value.holidays),
      workdays: new Set(value.workdays),
    },
  ]),
);

/** 纯内置日历快照：只含 years，不含手动覆盖/远程缓存。 */
export const BUILTIN_HOLIDAY_CALENDAR: AiHolidayCalendar = {
  years: new Map<number, AiHolidayCalendarYear>(
    [...BUILTIN_SETS].map(([year, sets]): [number, AiHolidayCalendarYear] => [
      year,
      { holidays: new Set(sets.holidays), workdays: new Set(sets.workdays) },
    ]),
  ),
};
