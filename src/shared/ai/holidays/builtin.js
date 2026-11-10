import { dateFromString, formatDateParts } from './dates.js';

export const BUILTIN_HOLIDAY_VERSION = 'builtin-2026-2027.1';
export const BUILTIN_HOLIDAY_SOURCE = '国务院办公厅';
export const HOLIDAY_OVERRIDES_SETTING = 'ai_holiday_overrides';
export const HOLIDAY_OVERRIDE_MAX_BYTES = 64 * 1024;
export const HOLIDAY_MAX_YEARS = 20;
export const HOLIDAY_MAX_DATES_PER_KIND = 400;

const BUILTIN_YEAR_RANGES = {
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

function expandRange(start, end) {
  const from = dateFromString(start);
  const to = dateFromString(end);
  if (!from || !to) return [];
  const out = [];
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

function buildBuiltinYears() {
  const years = {};
  for (const [yearText, config] of Object.entries(BUILTIN_YEAR_RANGES)) {
    const holidays = [];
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

export const BUILTIN_SETS = new Map(
  Object.entries(BUILTIN_HOLIDAYS).map(([year, value]) => [
    Number(year),
    {
      holidays: new Set(value.holidays),
      workdays: new Set(value.workdays),
    },
  ]),
);

/** 纯内置日历快照：只含 years，不含手动覆盖/远程缓存。 */
export const BUILTIN_HOLIDAY_CALENDAR = {
  years: new Map(
    [...BUILTIN_SETS].map(([year, sets]) => [
      year,
      { holidays: new Set(sets.holidays), workdays: new Set(sets.workdays) },
    ]),
  ),
};
