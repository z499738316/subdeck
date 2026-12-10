import type {
  AiHolidayCalendar,
  AiHolidayDate,
  AiHolidayDay,
  AiHolidayParts,
} from '../../../types/ai.js';
import { pad2 } from '../../string.js';

export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;

export function formatDateParts(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function dateFromString(text: unknown): AiHolidayDate | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text || ''))) return null;
  const [year, month, day] = String(text).split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, weekday: utc.getUTCDay() };
}

function shiftToBeijingParts(epochMs: number): AiHolidayParts {
  const shifted = new Date(epochMs + 8 * 60 * 60 * 1000);
  return partsFromUtc(shifted);
}

function partsFromUtc(date: Date): AiHolidayParts {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  return {
    year,
    month,
    day,
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    weekday: date.getUTCDay(),
    date: year * 10000 + month * 100 + day,
    dateText: formatDateParts(year, month, day),
  };
}

/** 只接受 ISO 8601 或「YYYY-MM-DD HH:mm」；后者按北京时间解释。 */
export function parseBeijingTime(input: unknown): AiHolidayParts {
  if (input instanceof Date) {
    if (!Number.isFinite(input.getTime())) throw new Error('时间无效');
    return shiftToBeijingParts(input.getTime());
  }
  const text = String(input == null ? '' : input).trim();
  if (!text) throw new Error('时间不能为空');

  const local = text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (local) {
    const [, yearText, monthText, dayText, hourText, minuteText, secondText] = local;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = secondText === undefined ? 0 : Number(secondText);
    const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
      utc.getUTCFullYear() !== year ||
      utc.getUTCMonth() !== month - 1 ||
      utc.getUTCDate() !== day ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      throw new Error('时间无效');
    }
    return partsFromUtc(utc);
  }

  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime())) throw new Error('时间无效');
  return shiftToBeijingParts(parsed.getTime());
}

export function formatBeijingMinute(parts: AiHolidayParts): string {
  if (!parts || !Number.isFinite(Number(parts.year))) return '';
  return `${parts.dateText || formatDateParts(parts.year, parts.month, parts.day)} ${pad2(
    parts.hour,
  )}:${pad2(parts.minute)}`;
}

/**
 * 按北京时间解析某天的 holiday / workday。
 * 返回 { holiday, workday, missingYear, year, weekday, dateText }。
 */
export function resolveHolidayDay(
  calendar: AiHolidayCalendar,
  parts: AiHolidayParts,
): AiHolidayDay {
  const year = Number(parts.year);
  const weekday = Number(parts.weekday);
  const dateText = parts.dateText || formatDateParts(parts.year, parts.month, parts.day);
  const sets = calendar?.years?.get(year);
  if (!sets) {
    return {
      holiday: false,
      workday: weekday >= 1 && weekday <= 5,
      missingYear: year,
      year,
      weekday,
      dateText,
    };
  }
  const holiday = sets.holidays.has(dateText);
  const workday = sets.workdays.has(dateText) || (!holiday && weekday >= 1 && weekday <= 5);
  return { holiday, workday, missingYear: null, year, weekday, dateText };
}
