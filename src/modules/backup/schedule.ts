/*
 * 调度纯函数（服务器本地时区）：每天一次、同一本地日期最多一次、首次开启不补跑、
 * 错过后下一次 tick 补跑一次、时钟回拨不重复。全部可在测试中用固定 Date 断言。
 */

const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export type ScheduleTime = { hour: number; minute: number };
export type ScheduleDecision = { run: boolean; planAt: number | null; dateKey: string | null };
export type ScheduleInput = {
  nowMs: number;
  autoEnabled: boolean;
  scheduleTime: string;
  enabledAtMs?: number | null;
  lastAttemptDateKey?: string | null;
};
export type ServerTimezone = { name: string; offset: string };

export function parseScheduleTime(value: unknown): ScheduleTime | null {
  const match = HHMM_PATTERN.exec(String(value ?? ''));
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function isValidScheduleTime(value: unknown): boolean {
  return parseScheduleTime(value) !== null;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/** 本地日期键 YYYY-MM-DD（按进程本地时区）。 */
export function localDateKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 某本地日期的计划时刻（毫秒）；DST 缺口由 Date 归一化，仍只产生一次执行机会。 */
export function scheduledAt(dateKey: string, scheduleTime: string): number | null {
  const time = parseScheduleTime(scheduleTime);
  if (!time) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const value = new Date(year, month - 1, day, time.hour, time.minute, 0, 0).getTime();
  return Number.isFinite(value) ? value : null;
}

function shiftDateKey(dateKey: string, days: number): string {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  const next = new Date(year, month - 1, day + days);
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
}

/**
 * 该 tick 是否应执行自动备份。
 */
export function shouldRunScheduled({
  nowMs,
  autoEnabled,
  scheduleTime,
  enabledAtMs = null,
  lastAttemptDateKey = null,
}: ScheduleInput): ScheduleDecision {
  if (!autoEnabled) return { run: false, planAt: null, dateKey: null };
  const todayKey = localDateKey(nowMs);
  let planKey = todayKey;
  let planAt = scheduledAt(todayKey, scheduleTime);
  if (planAt === null) return { run: false, planAt: null, dateKey: null };
  if (enabledAtMs !== null && Number.isFinite(enabledAtMs) && enabledAtMs >= planAt) {
    planKey = shiftDateKey(todayKey, 1);
    planAt = scheduledAt(planKey, scheduleTime);
  }
  if (nowMs < (planAt as number)) return { run: false, planAt, dateKey: planKey };
  if (lastAttemptDateKey && planKey <= lastAttemptDateKey) {
    return { run: false, planAt, dateKey: planKey };
  }
  return { run: true, planAt, dateKey: planKey };
}

/** 供 UI 展示的下次执行时间（ISO 字符串）；无计划/自动关闭返回 null。 */
export function nextScheduledRun({
  nowMs,
  autoEnabled,
  scheduleTime,
  enabledAtMs = null,
  lastAttemptDateKey = null,
}: ScheduleInput): number | null {
  if (!autoEnabled) return null;
  let key = localDateKey(nowMs);
  for (let index = 0; index < 4; index += 1) {
    const planAt = scheduledAt(key, scheduleTime);
    if (planAt !== null) {
      const enabledSkip = enabledAtMs !== null && enabledAtMs >= planAt;
      const attempted = lastAttemptDateKey && key <= lastAttemptDateKey;
      if (planAt > nowMs && !enabledSkip && !attempted) return planAt;
    }
    key = shiftDateKey(key, 1);
  }
  return null;
}

/** 服务器时区（名称 + UTC 偏移），如 { name: 'Asia/Shanghai', offset: '+08:00' }。 */
export function serverTimezone(nowMs = Date.now()): ServerTimezone {
  let name: string;
  try {
    name = new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    name = 'UTC';
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: name,
      timeZoneName: 'longOffset',
    }).formatToParts(new Date(nowMs));
    const zone = parts.find((part) => part.type === 'timeZoneName')?.value || '';
    const match = /GMT([+-]\d{2}:\d{2})/.exec(zone);
    return { name, offset: match ? match[1] : '+00:00' };
  } catch {
    return { name, offset: '+00:00' };
  }
}
