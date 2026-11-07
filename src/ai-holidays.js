/*
 * 中国法定节假日与调休数据（1.28.0）。
 *
 * - 内置 2026 / 2027 表来自国务院办公厅通知，只覆盖放假日与调休上班日；
 *   调休补班日不是法定节假日，holiday=false、workday=true。
 * - 所有判定固定按 Asia/Shanghai（UTC+8，无夏令时），与服务器 TZ 无关。
 * - 管理员可通过设置表 ai_holiday_overrides 保存 JSON 覆盖表；覆盖按年份
 *   整体替换内置表，未覆盖年份继续使用内置表。
 * - 未知年份降级：holiday=false，workday=周一至周五，并返回 missingYear，
 *   由统计/试算层提示，不阻断查询。
 */
import { getSetting, setSetting } from './db.js';

export const BUILTIN_HOLIDAY_VERSION = 'builtin-2026-2027.1';
export const BUILTIN_HOLIDAY_SOURCE = '国务院办公厅';
export const HOLIDAY_OVERRIDES_SETTING = 'ai_holiday_overrides';
export const HOLIDAY_OVERRIDE_MAX_BYTES = 64 * 1024;
export const HOLIDAY_MAX_YEARS = 20;
export const HOLIDAY_MAX_DATES_PER_KIND = 400;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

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
    workdays: [
      '2026-01-04',
      '2026-02-14',
      '2026-02-28',
      '2026-05-09',
      '2026-09-20',
      '2026-10-10',
    ],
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

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatDateParts(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function dateFromString(text) {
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

function expandRange(start, end) {
  const from = dateFromString(start);
  const to = dateFromString(end);
  if (!from || !to) return [];
  const out = [];
  const cursor = new Date(Date.UTC(from.year, from.month - 1, from.day));
  const last = Date.UTC(to.year, to.month - 1, to.day);
  while (cursor.getTime() <= last) {
    out.push(
      formatDateParts(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate())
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

const BUILTIN_SETS = new Map(
  Object.entries(BUILTIN_HOLIDAYS).map(([year, value]) => [
    Number(year),
    {
      holidays: new Set(value.holidays),
      workdays: new Set(value.workdays),
    },
  ])
);

/** 只接受 ISO 8601 或「YYYY-MM-DD HH:mm」；后者按北京时间解释。 */
export function parseBeijingTime(input) {
  if (input instanceof Date) {
    if (!Number.isFinite(input.getTime())) throw new Error('时间无效');
    return shiftToBeijingParts(input.getTime());
  }
  const text = String(input == null ? '' : input).trim();
  if (!text) throw new Error('时间不能为空');

  const local = text.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/
  );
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

function shiftToBeijingParts(epochMs) {
  const shifted = new Date(epochMs + 8 * 60 * 60 * 1000);
  return partsFromUtc(shifted);
}

function partsFromUtc(date) {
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

export function formatBeijingMinute(parts) {
  if (!parts || !Number.isFinite(Number(parts.year))) return '';
  return `${parts.dateText || formatDateParts(parts.year, parts.month, parts.day)} ${pad2(
    parts.hour
  )}:${pad2(parts.minute)}`;
}

function validateJsonSize(raw) {
  return Buffer.byteLength(raw, 'utf8');
}

function jsonErrorIndex(error) {
  const text = String(error?.message || '');
  const match = text.match(/position\s+(\d+)/i);
  return match ? Number(match[1]) : 0;
}

/**
 * 校验并归一化管理员覆盖 JSON。
 * 返回 { ok:true, value, warnings } 或 { ok:false, errors }。
 * errors[] 尽量带 index/length（JSON 语法错误）或 year/date（业务错误）。
 */
export function validateHolidayOverrides(rawText) {
  const text = String(rawText == null ? '' : rawText);
  const bytes = validateJsonSize(text);
  if (bytes > HOLIDAY_OVERRIDE_MAX_BYTES) {
    return {
      ok: false,
      errors: [
        {
          message: `覆盖数据不能超过 64 KB（当前 ${(bytes / 1024).toFixed(1)} KB）`,
          index: HOLIDAY_OVERRIDE_MAX_BYTES,
          length: 1,
        },
      ],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          message: `JSON 格式错误：${error.message}`,
          index: jsonErrorIndex(error),
          length: 1,
        },
      ],
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, errors: [{ message: '顶层必须是 JSON 对象', index: 0, length: 1 }] };
  }

  const errors = [];
  const warnings = [];
  const version = typeof parsed.version === 'string' ? parsed.version.trim() : '';
  if (!version) {
    errors.push({ message: 'version 必须是非空字符串', index: 0, length: 1 });
  } else if (Array.from(version).length > 64) {
    errors.push({ message: 'version 不能超过 64 个字符', index: 0, length: 1 });
  }
  if (parsed.source !== undefined && typeof parsed.source !== 'string') {
    errors.push({ message: 'source 必须是字符串', index: 0, length: 1 });
  } else if (typeof parsed.source === 'string' && Array.from(parsed.source).length > 200) {
    errors.push({ message: 'source 不能超过 200 个字符', index: 0, length: 1 });
  }
  const yearsInput = parsed.years;
  if (!yearsInput || typeof yearsInput !== 'object' || Array.isArray(yearsInput)) {
    errors.push({ message: 'years 必须是对象', index: 0, length: 1 });
    return { ok: false, errors, warnings };
  }
  const yearKeys = Object.keys(yearsInput);
  if (yearKeys.length < 1 || yearKeys.length > HOLIDAY_MAX_YEARS) {
    errors.push({
      message: `years 需要 1–${HOLIDAY_MAX_YEARS} 个年份`,
      index: 0,
      length: 1,
    });
  }

  for (const key of Object.keys(parsed)) {
    if (!['version', 'source', 'years'].includes(key)) {
      warnings.push(`已忽略未知字段 ${key}`);
    }
  }

  const years = {};
  for (const yearKey of yearKeys) {
    if (!/^\d{4}$/.test(yearKey)) {
      errors.push({ message: `${yearKey}：年份必须是四位数字`, year: yearKey });
      continue;
    }
    const year = Number(yearKey);
    if (year < MIN_YEAR || year > MAX_YEAR) {
      errors.push({ message: `${yearKey}：年份需在 ${MIN_YEAR}–${MAX_YEAR} 之间`, year: yearKey });
      continue;
    }
    const value = yearsInput[yearKey];
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push({ message: `${yearKey}：配置必须是对象`, year: yearKey });
      continue;
    }
    for (const field of Object.keys(value)) {
      if (!['holidays', 'workdays'].includes(field)) {
        warnings.push(`${yearKey}：已忽略未知字段 ${field}`);
      }
    }
    const sets = {};
    let yearOk = true;
    for (const kind of ['holidays', 'workdays']) {
      const list = value[kind] === undefined ? [] : value[kind];
      if (!Array.isArray(list)) {
        errors.push({ message: `${yearKey}：${kind} 必须是数组`, year: yearKey });
        yearOk = false;
        continue;
      }
      if (list.length > HOLIDAY_MAX_DATES_PER_KIND) {
        errors.push({
          message: `${yearKey}：${kind} 超过 ${HOLIDAY_MAX_DATES_PER_KIND} 条`,
          year: yearKey,
        });
        yearOk = false;
      }
      const seen = new Set();
      for (const dateText of list) {
        if (typeof dateText !== 'string') {
          errors.push({ message: `${yearKey}：${kind} 中的日期必须是字符串`, year: yearKey });
          yearOk = false;
          continue;
        }
        const date = dateFromString(dateText);
        if (!date) {
          errors.push({ message: `${yearKey}：${dateText} 不是有效日期`, year: yearKey, date: dateText });
          yearOk = false;
          continue;
        }
        if (date.year !== year) {
          errors.push({
            message: `${yearKey}：${dateText} 不属于 ${yearKey} 年`,
            year: yearKey,
            date: dateText,
          });
          yearOk = false;
          continue;
        }
        if (seen.has(dateText)) {
          errors.push({ message: `${yearKey}：${dateText} 重复`, year: yearKey, date: dateText });
          yearOk = false;
          continue;
        }
        seen.add(dateText);
      }
      sets[kind] = seen;
    }
    if (!yearOk) continue;
    const conflict = [...sets.holidays].find((dateText) => sets.workdays.has(dateText));
    if (conflict) {
      errors.push({
        message: `${conflict} 同时出现在 holidays 与 workdays`,
        year: yearKey,
        date: conflict,
      });
      continue;
    }
    years[yearKey] = {
      holidays: [...sets.holidays].sort(),
      workdays: [...sets.workdays].sort(),
    };
  }

  if (errors.length) return { ok: false, errors, warnings };
  return {
    ok: true,
    value: {
      version,
      source: typeof parsed.source === 'string' ? parsed.source.trim() : '',
      years,
    },
    warnings,
  };
}

/** 读取并校验 DB 中的覆盖表；脏数据忽略并给出 warning，不影响内置表。 */
export function readHolidayOverrides() {
  const raw = String(getSetting(HOLIDAY_OVERRIDES_SETTING, '') || '').trim();
  if (!raw) return { value: null, raw: '', warnings: [] };
  const result = validateHolidayOverrides(raw);
  if (!result.ok) {
    return {
      value: null,
      raw,
      warnings: ['已保存的节假日覆盖数据无效，已回退内置表'],
    };
  }
  return { value: result.value, raw, warnings: result.warnings };
}

/**
 * 合并内置表与覆盖表。覆盖年份整体替换内置年份。
 * calendar: { years: Map<number,{holidays:Set,workdays:Set}>, overrides, warnings }
 */
export function loadHolidayCalendar() {
  const stored = readHolidayOverrides();
  const years = new Map();
  for (const [year, sets] of BUILTIN_SETS) {
    years.set(year, { holidays: new Set(sets.holidays), workdays: new Set(sets.workdays) });
  }
  if (stored.value) {
    for (const [yearText, value] of Object.entries(stored.value.years)) {
      years.set(Number(yearText), {
        holidays: new Set(value.holidays),
        workdays: new Set(value.workdays),
      });
    }
  }
  return {
    years,
    overrides: stored.value,
    warnings: stored.warnings,
  };
}

/**
 * 按北京时间解析某天的 holiday / workday。
 * 返回 { holiday, workday, missingYear, year, weekday, dateText }。
 */
export function resolveHolidayDay(calendar, parts) {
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

/** 解析请求时间并返回北京时间 + 节假日判定，供表达式变量构造复用。 */
export function resolveRequestDay(createdAt, calendar = loadHolidayCalendar()) {
  const parts = parseBeijingTime(createdAt);
  return { parts, ...resolveHolidayDay(calendar, parts) };
}

function yearRangeText(years) {
  if (!years.length) return '';
  return years.length === 1 ? String(years[0]) : `${years[0]}–${years[years.length - 1]}`;
}

function prettyJson(value) {
  return value ? JSON.stringify(value, null, 2) : '';
}

/** 设置页/管理接口使用的完整日历描述；不含任何密钥。 */
export function describeHolidayCalendar() {
  const stored = readHolidayOverrides();
  const overrideYears = stored.value
    ? Object.keys(stored.value.years)
        .map(Number)
        .sort((a, b) => a - b)
    : [];
  return {
    builtin: {
      version: BUILTIN_HOLIDAY_VERSION,
      source: BUILTIN_HOLIDAY_SOURCE,
      years: BUILTIN_HOLIDAY_YEARS,
      yearsText: yearRangeText(BUILTIN_HOLIDAY_YEARS),
    },
    overrides: stored.value
      ? {
          version: stored.value.version,
          source: stored.value.source,
          years: overrideYears,
          yearsText: yearRangeText(overrideYears),
        }
      : null,
    json: stored.raw,
    warnings: stored.warnings,
  };
}

/** 保存覆盖表；空字符串表示清除覆盖（等同于恢复内置）。非法输入不改旧值。 */
export function saveHolidayOverrides(rawText) {
  const text = String(rawText == null ? '' : rawText).trim();
  if (!text) {
    setSetting(HOLIDAY_OVERRIDES_SETTING, '');
    return { ok: true, ...describeHolidayCalendar() };
  }
  const result = validateHolidayOverrides(text);
  if (!result.ok) return { ok: false, errors: result.errors, warnings: result.warnings };
  const canonical = JSON.stringify(result.value, null, 2);
  setSetting(HOLIDAY_OVERRIDES_SETTING, canonical);
  return { ok: true, ...describeHolidayCalendar(), warnings: result.warnings };
}

export function resetHolidayOverrides() {
  setSetting(HOLIDAY_OVERRIDES_SETTING, '');
  return describeHolidayCalendar();
}
