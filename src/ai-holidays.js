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
import {
  HOLIDAY_BACKUP_HOST,
  HOLIDAY_BACKUP_SOURCE,
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_PRIMARY_SOURCE,
  getHolidayCacheVersion,
  holidayWindowYears,
  listHolidayFetchStates,
  readHolidayCacheSnapshot,
  readHolidayRemoteConfig,
} from './holiday-fetch.js';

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
 * 把远程缓存行还原为集合。缓存数据可能来自旧版本或被外部修改，任何非法
 * 日期、年份错位、放假/补班交叉都视为整行无效，回退内置，不猜测。
 */
function cacheRowSets(row) {
  if (!row || !Array.isArray(row.holidays) || !Array.isArray(row.workdays)) {
    return { ok: false };
  }
  const holidays = new Set();
  const workdays = new Set();
  for (const dateText of row.holidays) {
    const date = dateFromString(dateText);
    if (!date || date.year !== Number(row.year)) return { ok: false };
    holidays.add(dateText);
  }
  for (const dateText of row.workdays) {
    const date = dateFromString(dateText);
    if (!date || date.year !== Number(row.year)) return { ok: false };
    if (holidays.has(dateText)) return { ok: false };
    workdays.add(dateText);
  }
  if (holidays.size > HOLIDAY_MAX_DATES_PER_KIND || workdays.size > HOLIDAY_MAX_DATES_PER_KIND) {
    return { ok: false };
  }
  return { ok: true, holidays, workdays };
}

function buildHolidayCalendar(now = Date.now()) {
  const stored = readHolidayOverrides();
  const snapshot = readHolidayCacheSnapshot({ now });
  const years = new Map();
  const sources = new Map();
  for (const [year, sets] of BUILTIN_SETS) {
    years.set(year, { holidays: new Set(sets.holidays), workdays: new Set(sets.workdays) });
    sources.set(year, 'builtin');
  }
  const warnings = [...stored.warnings];
  const remoteYears = new Map();
  for (const [year, row] of snapshot.rows) {
    remoteYears.set(year, row);
    if (snapshot.conflictYears.has(year)) {
      warnings.push(`${year} 年远程节假日存在跨年冲突，已回退内置表`);
      continue;
    }
    const sets = cacheRowSets(row);
    if (!sets.ok) {
      warnings.push(`${year} 年远程缓存数据无效，已回退内置表`);
      continue;
    }
    // 远程按年整体替换内置；fresh/stale 都优先于内置（stale 是上次成功数据）。
    years.set(year, { holidays: sets.holidays, workdays: sets.workdays });
    sources.set(year, 'remote');
    if (row.status === 'stale') {
      warnings.push(`${year} 年远程缓存已过期，仍使用上次成功数据`);
    }
  }
  if (stored.value) {
    for (const [yearText, value] of Object.entries(stored.value.years)) {
      years.set(Number(yearText), {
        holidays: new Set(value.holidays),
        workdays: new Set(value.workdays),
      });
      sources.set(Number(yearText), 'manual');
    }
  }
  return {
    years,
    overrides: stored.value,
    warnings: [...new Set(warnings)],
    sources,
    remoteYears,
    conflictYears: snapshot.conflictYears,
    remoteSnapshot: snapshot,
    now,
  };
}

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

function toTime(value) {
  const at = Date.parse(String(value || ''));
  return Number.isFinite(at) ? at : 0;
}

function latestStateForYear(states, year) {
  const rows = states.filter((row) => Number(row.year) === Number(year));
  if (!rows.length) return null;
  return rows.sort((a, b) => toTime(b.lastAttemptAt) - toTime(a.lastAttemptAt))[0];
}

function latestErrorForYear(states, year) {
  const rows = states
    .filter(
      (row) =>
        Number(row.year) === Number(year) &&
        row.lastErrorAt &&
        row.lastErrorCode &&
        row.lastErrorCode !== 'not_published'
    )
    .sort((a, b) => toTime(b.lastErrorAt) - toTime(a.lastErrorAt));
  const row = rows[0];
  if (!row) return null;
  return {
    code: row.lastErrorCode,
    host: row.lastErrorHost || '',
    httpStatus: Number(row.lastHttpStatus) || 0,
    at: row.lastErrorAt || '',
    source: row.source,
  };
}

function sourceLabel(source, remoteSource) {
  if (source === 'manual') return '手动覆盖';
  if (source === 'remote') {
    return remoteSource === HOLIDAY_BACKUP_SOURCE ? '远程 timor' : '远程 holiday-cn';
  }
  if (source === 'builtin') return '内置';
  return '工作日回退';
}

function yearFetchStatus(calendar, year, state, config) {
  if (calendar.sources.get(year) === 'manual') return 'manual';
  if (!config.enabled) return calendar.years.has(year) ? 'builtin' : 'weekday';
  if (calendar.conflictYears.has(year)) return 'conflict';
  if (calendar.sources.get(year) === 'remote') {
    const row = calendar.remoteYears.get(year);
    return row?.status === 'stale' ? 'stale' : 'fresh';
  }
  if (state?.lastErrorCode === 'not_published') return 'not_published';
  if (
    state?.lastErrorCode &&
    state.lastErrorCode !== 'not_published' &&
    toTime(state.lastErrorAt) > 0
  ) {
    return 'error';
  }
  return calendar.years.has(year) ? 'builtin' : 'weekday';
}

function describeRemoteBlock(calendar, states, config, now) {
  const windowYears = holidayWindowYears(now);
  const builtinYears = BUILTIN_HOLIDAY_YEARS;
  const overrideYears = calendar.overrides
    ? Object.keys(calendar.overrides.years).map(Number)
    : [];
  const years = [
    ...new Set([
      ...builtinYears,
      ...overrideYears,
      ...calendar.remoteSnapshot.rawRows.keys(),
      ...states.map((row) => Number(row.year)),
      ...windowYears,
    ]),
  ]
    .filter((year) => Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR)
    .sort((a, b) => a - b);

  const yearRows = years.map((year) => {
    const source = calendar.sources.get(year) || (calendar.years.has(year) ? 'builtin' : 'none');
    const row = calendar.remoteSnapshot.rawRows.get(year) || calendar.remoteYears.get(year) || null;
    const state = latestStateForYear(states, year);
    const lastError = latestErrorForYear(states, year);
    const sets = calendar.years.get(year);
    const status = yearFetchStatus(calendar, year, state, config);
    const freshBase = Math.max(
      Date.parse(row?.fetchedAt || '') || 0,
      Date.parse(row?.checkedAt || '') || 0
    );
    const remoteStatus =
      row && row.status === 'conflict'
        ? 'conflict'
        : row
          ? freshBase > 0 && now - freshBase <= config.refreshHours * 3600_000
            ? 'fresh'
            : 'stale'
          : '';
    const warnings = [];
    if (row?.status === 'conflict') {
      warnings.push('远程数据跨年冲突，已回退内置表');
    }
    if (row?.status === 'stale' && source !== 'manual') {
      warnings.push('使用上次成功缓存，等待刷新');
    }
    if (calendar.overrides?.years?.[String(year)] && row) {
      warnings.push('远程缓存已保留，但被手动覆盖');
    }
    return {
      year,
      source,
      sourceLabel: sourceLabel(source, row?.source),
      status,
      remoteStatus,
      remoteSource: row?.source || '',
      remoteActive: config.enabled && Boolean(row) && row.status !== 'conflict',
      remoteCovered: Boolean(calendar.overrides?.years?.[String(year)] && row),
      fetchedAt: row?.fetchedAt || '',
      checkedAt: row?.checkedAt || '',
      holidays: sets ? sets.holidays.size : 0,
      workdays: sets ? sets.workdays.size : 0,
      entries: row?.entries || 0,
      payloadBytes: row?.payloadBytes || 0,
      lastError,
      lastAttemptAt: state?.lastAttemptAt || '',
      nextRetryAt: state?.nextRetryAt || '',
      warnings,
    };
  });

  const sourceStates = [HOLIDAY_PRIMARY_SOURCE, HOLIDAY_BACKUP_SOURCE].map((source) => {
    const rows = states.filter((row) => row.source === source);
    const latest = rows.sort(
      (a, b) => toTime(b.lastAttemptAt) - toTime(a.lastAttemptAt)
    )[0];
    const lastErrorRow = rows
      .filter(
        (row) =>
          row.lastErrorAt &&
          row.lastErrorCode &&
          row.lastErrorCode !== 'not_published'
      )
      .sort((a, b) => toTime(b.lastErrorAt) - toTime(a.lastErrorAt))[0];
    const nextRetry = rows
      .map((row) => toTime(row.nextRetryAt))
      .filter(Boolean)
      .sort((a, b) => a - b)[0];
    return {
      source,
      label: source === HOLIDAY_PRIMARY_SOURCE ? 'holiday-cn' : 'timor.tech',
      hosts: source === HOLIDAY_PRIMARY_SOURCE ? HOLIDAY_PRIMARY_HOSTS : [HOLIDAY_BACKUP_HOST],
      lastAttempt: latest?.lastAttemptAt || '',
      lastSuccess: latest?.lastSuccessAt || '',
      lastError: lastErrorRow
        ? {
            code: lastErrorRow.lastErrorCode,
            host: lastErrorRow.lastErrorHost || '',
            httpStatus: Number(lastErrorRow.lastHttpStatus) || 0,
            at: lastErrorRow.lastErrorAt || '',
            year: Number(lastErrorRow.year),
          }
        : null,
      nextRetryAt: nextRetry ? new Date(nextRetry).toISOString() : '',
      consecutiveFailures: latest ? Number(latest.consecutiveFailures) || 0 : 0,
    };
  });

  const lastAttempt = states
    .map((row) => toTime(row.lastAttemptAt))
    .filter(Boolean)
    .sort((a, b) => b - a)[0];
  const lastErrorState = states
    .filter(
      (row) =>
        row.lastErrorAt &&
        row.lastErrorCode &&
        row.lastErrorCode !== 'not_published'
    )
    .sort((a, b) => toTime(b.lastErrorAt) - toTime(a.lastErrorAt))[0];

  const nextCandidates = [];
  if (config.enabled) {
    for (const year of windowYears) {
      const row = calendar.remoteSnapshot.rawRows.get(year);
      const freshBase = row
        ? Math.max(toTime(row.fetchedAt), toTime(row.checkedAt))
        : 0;
      if (row && row.status !== 'conflict' && freshBase) {
        nextCandidates.push(freshBase + config.refreshHours * 3600_000);
      }
      const state = latestStateForYear(states, year);
      if (state?.nextRetryAt && toTime(state.nextRetryAt)) {
        nextCandidates.push(toTime(state.nextRetryAt));
      }
    }
    if (!nextCandidates.length) nextCandidates.push(now);
  }
  const nextRefreshAt = nextCandidates.length
    ? new Date(Math.min(...nextCandidates)).toISOString()
    : '';

  return {
    enabled: config.enabled,
    refreshHours: config.refreshHours,
    lastManualRefreshAt: config.lastManualRefreshAt,
    primary: {
      source: HOLIDAY_PRIMARY_SOURCE,
      label: 'holiday-cn',
      description: 'jsDelivr → GitHub raw',
      hosts: HOLIDAY_PRIMARY_HOSTS,
    },
    backup: {
      source: HOLIDAY_BACKUP_SOURCE,
      label: 'timor.tech',
      description: '仅主源失败时调用',
      hosts: [HOLIDAY_BACKUP_HOST],
    },
    windowYears,
    years: yearRows,
    effectiveYears: yearRows
      .filter((row) => ['manual', 'remote', 'builtin'].includes(row.source))
      .map((row) => row.year),
    conflictYears: [...calendar.conflictYears].sort((a, b) => a - b),
    lastAttempt: lastAttempt ? new Date(lastAttempt).toISOString() : '',
    lastError: lastErrorState
      ? {
          code: lastErrorState.lastErrorCode,
          host: lastErrorState.lastErrorHost || '',
          httpStatus: Number(lastErrorState.lastHttpStatus) || 0,
          at: lastErrorState.lastErrorAt || '',
          source: lastErrorState.source,
          year: Number(lastErrorState.year),
        }
      : null,
    nextRefreshAt,
    sourceStates,
  };
}

/** 设置页/管理接口使用的完整日历描述；不含任何密钥或响应原文。 */
export function describeHolidayCalendar({ now = Date.now() } = {}) {
  const stored = readHolidayOverrides();
  const calendar = buildHolidayCalendar(now);
  const overrideYears = stored.value
    ? Object.keys(stored.value.years)
        .map(Number)
        .sort((a, b) => a - b)
    : [];
  const config = readHolidayRemoteConfig();
  const states = listHolidayFetchStates();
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
    remote: describeRemoteBlock(calendar, states, config, now),
    json: stored.raw,
    warnings: calendar.warnings,
  };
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
