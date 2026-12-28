/*
 * 触发器时间表达式的人类可读描述（Phase 2 批次 3，02-ui §16.2-4：接口派生单一事实来源，
 * 前端只消费、缺失回退原表达式）。纯函数：不读时钟、不依赖 db/HTTP；只描述本仓受控语法
 * （5 段 cron，见 cron-schedule.ts）的常见模式；无法可靠描述的形状返回 null（宁可少说）。
 * 描述不含年份与秒位（语法本身不支持）；时区为服务器进程本地时间（与 nextFireTime 同口径）。
 */

/** 段的原子集合：纯数字或 `*`；`?` 视为 `*`（周 / 日位惯用）。 */
function atoms(field: string): string[] | null {
  if (field === '*' || field === '?') return ['*'];
  if (/^\d{1,2}$/.test(field)) return [field];
  return null;
}

/** 步进形式（星号斜杠 n）：仅「无起点步进」支持描述；其余 null。 */
function starStep(field: string): number | null {
  const match = /^\*\/(\d{1,3})$/.exec(field);
  if (!match) return null;
  const step = Number(match[1]);
  return step >= 1 && step <= 59 ? step : null;
}

/** 列表段：仅纯数字逗号列表（如 `0,15,30`）支持描述。 */
function numberList(field: string): number[] | null {
  if (!/^\d{1,2}(,\d{1,2})*$/.test(field)) return null;
  const values = field.split(',').map(Number);
  return values.every((value) => value >= 0 && value <= 59) ? values : null;
}

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'] as const;

/** 周字段归一：0/7 → 周日；只支持单值或 `?`/`*`。 */
function weekdayAtom(field: string): string | null {
  const list = atoms(field === '?' ? '*' : field);
  if (!list) return null;
  if (list[0] === '*') return '*';
  const value = Number(list[0]);
  if (value < 0 || value > 7) return null;
  return WEEKDAY_NAMES[value === 7 ? 0 : value] ?? null;
}

function hhmm(minuteField: string, hourField: string): string | null {
  const minutes = atoms(minuteField);
  const hours = atoms(hourField);
  if (!minutes || !hours || minutes[0] === '*' || hours[0] === '*') return null;
  const minute = Number(minutes[0]);
  const hour = Number(hours[0]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/**
 * 描述一条 cron 表达式；无法可靠描述返回 null（前端回退原表达式）。
 * 覆盖：每天 HH:mm、每周{周X} HH:mm、每月 N 日 HH:mm、每小时第 N 分、每 N 分钟、
 * 每小时第 {列表} 分、每天 {列表} 点 HH:mm 列表形（如 `0 8,20 * * *` → 每天 08:20 与 20:20）。
 */
/** 月内限定形状（日 / 月位非通配）：仅「每月 N 日 HH:mm」。 */
function describeMonthlyShape(
  minute: string,
  hour: string,
  day: string,
  month: string,
): string | null {
  const dayAny = (atoms(day) ?? [null])[0] === '*';
  const monthAny = (atoms(month) ?? [null])[0] === '*';
  if (dayAny && !monthAny) return null;
  const dayValue = (atoms(day) ?? [null])[0];
  const time = hhmm(minute, hour);
  if (!dayAny && monthAny && time && /^\d{1,2}$/.test(dayValue ?? '')) {
    return `每月 ${Number(dayValue)} 日 ${time}`;
  }
  return null;
}

/** 通用周期形状：步进 / 每小时第 N 分 / 每天多小时列表。 */
function describeRecurringShape(minute: string, hour: string): string | null {
  const minuteStep = starStep(minute);
  const hourStep = starStep(hour);
  if (minuteStep !== null && hourStep !== null) {
    return minuteStep === 1 ? `每 ${hourStep} 小时` : `每 ${minuteStep} 分钟`;
  }
  if (minuteStep !== null && (atoms(hour) ?? [null])[0] === '*') {
    return `每 ${minuteStep} 分钟`;
  }
  if (hourStep !== null && (atoms(minute) ?? [null])[0] === '*') {
    return `每 ${hourStep} 小时`;
  }
  if ((atoms(hour) ?? [null])[0] === '*') {
    const minuteList = numberList(minute);
    if (minuteList) {
      return `每小时第 ${minuteList.map((value) => String(value).padStart(2, '0')).join('、')} 分`;
    }
    const minuteSingle = (atoms(minute) ?? [null])[0];
    if (minuteSingle !== null && minuteSingle !== '*' && !minute.includes('/')) {
      return `每小时第 ${String(Number(minuteSingle)).padStart(2, '0')} 分`;
    }
    return null;
  }
  const hourList = numberList(hour);
  const minuteSingle = (atoms(minute) ?? [null])[0];
  if (
    hourList &&
    minuteSingle !== null &&
    minuteSingle !== '*' &&
    !minute.includes('/') &&
    Number(minuteSingle) <= 59
  ) {
    const times = hourList.map(
      (value) =>
        `${String(value).padStart(2, '0')}:${String(Number(minuteSingle)).padStart(2, '0')}`,
    );
    return `每天 ${times.join(' 与 ')}`;
  }
  return null;
}

export function describeCronSchedule(pattern: string): string | null {
  const fields = pattern.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, day, month, week] = fields;
  const dayAny = (atoms(day) ?? [null])[0] === '*';
  const monthAny = (atoms(month) ?? [null])[0] === '*';
  if (!dayAny || !monthAny) return describeMonthlyShape(minute, hour, day, month);
  const weekName = weekdayAtom(week);
  const time = hhmm(minute, hour);
  if (weekName !== '*') {
    return time ? `每周${weekName} ${time}` : null;
  }
  if (time) return `每天 ${time}`;
  return describeRecurringShape(minute, hour);
}
