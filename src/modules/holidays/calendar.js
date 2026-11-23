/*
 * 节假日日历读取（叶子模块）：DB 覆盖表 + 远程缓存 → 可求值日历。
 *
 * holidays（写入/缓存 memo）与 holiday-describe（描述输出）都消费本模块；
 * 下沉到叶子模块后，两者之间不再互相 import。
 */
import { getSetting } from '../../db.js';
import {
  HOLIDAY_MAX_DATES_PER_KIND,
  HOLIDAY_OVERRIDES_SETTING,
  validateHolidayOverrides,
} from '../../shared/ai/holidays/index.js';
import { BUILTIN_SETS } from '../../shared/ai/holidays/builtin.js';
import { dateFromString } from '../../shared/ai/holidays/dates.js';
import { readHolidayCacheSnapshot } from '../../holiday-fetch.js';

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

export function buildHolidayCalendar(now = Date.now()) {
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
