import {
  HOLIDAY_MAX_DATES_PER_KIND,
  HOLIDAY_MAX_YEARS,
  HOLIDAY_OVERRIDE_MAX_BYTES,
} from './builtin.js';
import { MAX_YEAR, MIN_YEAR, dateFromString } from './dates.js';

function validateJsonSize(raw) {
  return Buffer.byteLength(raw, 'utf8');
}

function jsonErrorIndex(error) {
  const text = String(error?.message || '');
  const match = text.match(/position\s+(\d+)/i);
  return match ? Number(match[1]) : 0;
}

function parseOverrideText(text, maxBytes = HOLIDAY_OVERRIDE_MAX_BYTES) {
  const bytes = validateJsonSize(text);
  if (bytes > maxBytes) {
    return {
      ok: false,
      errors: [
        {
          message: `覆盖数据不能超过 ${Math.round(maxBytes / 1024)} KB（当前 ${(bytes / 1024).toFixed(1)} KB）`,
          index: maxBytes,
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
  return { ok: true, parsed };
}

function validateMeta(parsed, errors) {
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
  return version;
}

function validateYearKey(yearKey, errors) {
  if (!/^\d{4}$/.test(yearKey)) {
    errors.push({ message: `${yearKey}：年份必须是四位数字`, year: yearKey });
    return false;
  }
  const year = Number(yearKey);
  if (year < MIN_YEAR || year > MAX_YEAR) {
    errors.push({ message: `${yearKey}：年份需在 ${MIN_YEAR}–${MAX_YEAR} 之间`, year: yearKey });
    return false;
  }
  return true;
}

function validateYearList(yearKey, kind, input, errors) {
  const list = input === undefined ? [] : input;
  if (!Array.isArray(list)) {
    errors.push({ message: `${yearKey}：${kind} 必须是数组`, year: yearKey });
    return { ok: false, set: new Set() };
  }
  let ok = true;
  if (list.length > HOLIDAY_MAX_DATES_PER_KIND) {
    errors.push({
      message: `${yearKey}：${kind} 超过 ${HOLIDAY_MAX_DATES_PER_KIND} 条`,
      year: yearKey,
    });
    ok = false;
  }
  const seen = new Set();
  for (const dateText of list) {
    if (typeof dateText !== 'string') {
      errors.push({ message: `${yearKey}：${kind} 中的日期必须是字符串`, year: yearKey });
      ok = false;
      continue;
    }
    const date = dateFromString(dateText);
    if (!date) {
      errors.push({
        message: `${yearKey}：${dateText} 不是有效日期`,
        year: yearKey,
        date: dateText,
      });
      ok = false;
      continue;
    }
    if (date.year !== Number(yearKey)) {
      errors.push({
        message: `${yearKey}：${dateText} 不属于 ${yearKey} 年`,
        year: yearKey,
        date: dateText,
      });
      ok = false;
      continue;
    }
    if (seen.has(dateText)) {
      errors.push({ message: `${yearKey}：${dateText} 重复`, year: yearKey, date: dateText });
      ok = false;
      continue;
    }
    seen.add(dateText);
  }
  return { ok, set: seen };
}

function validateYearConfig(yearKey, value, warnings, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push({ message: `${yearKey}：配置必须是对象`, year: yearKey });
    return null;
  }
  for (const field of Object.keys(value)) {
    if (!['holidays', 'workdays'].includes(field)) {
      warnings.push(`${yearKey}：已忽略未知字段 ${field}`);
    }
  }
  const sets = {};
  let yearOk = true;
  for (const kind of ['holidays', 'workdays']) {
    const result = validateYearList(yearKey, kind, value[kind], errors);
    sets[kind] = result.set;
    if (!result.ok) yearOk = false;
  }
  if (!yearOk) return null;
  const conflict = [...sets.holidays].find((dateText) => sets.workdays.has(dateText));
  if (conflict) {
    errors.push({
      message: `${conflict} 同时出现在 holidays 与 workdays`,
      year: yearKey,
      date: conflict,
    });
    return null;
  }
  return {
    holidays: [...sets.holidays].sort(),
    workdays: [...sets.workdays].sort(),
  };
}

function validateYears(yearsInput, errors, warnings) {
  const years = {};
  for (const yearKey of Object.keys(yearsInput)) {
    if (!validateYearKey(yearKey, errors)) continue;
    const value = validateYearConfig(yearKey, yearsInput[yearKey], warnings, errors);
    if (value) years[yearKey] = value;
  }
  return years;
}

/**
 * 校验并归一化管理员覆盖 JSON。
 * 返回 { ok:true, value, warnings } 或 { ok:false, errors }。
 * errors[] 尽量带 index/length（JSON 语法错误）或 year/date（业务错误）。
 */
export function validateHolidayOverrides(rawText, { maxBytes = HOLIDAY_OVERRIDE_MAX_BYTES } = {}) {
  const text = String(rawText == null ? '' : rawText);
  const parsed = parseOverrideText(text, maxBytes);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };

  const data = parsed.parsed;
  const errors = [];
  const warnings = [];
  const version = validateMeta(data, errors);
  const yearsInput = data.years;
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

  for (const key of Object.keys(data)) {
    if (!['version', 'source', 'years'].includes(key)) {
      warnings.push(`已忽略未知字段 ${key}`);
    }
  }

  const years = validateYears(yearsInput, errors, warnings);

  if (errors.length) return { ok: false, errors, warnings };
  return {
    ok: true,
    value: {
      version,
      source: typeof data.source === 'string' ? data.source.trim() : '',
      years,
    },
    warnings,
  };
}
