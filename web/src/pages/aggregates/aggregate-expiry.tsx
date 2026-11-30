/*
 * 聚合有效期（2.6.6 功能批）：卡片第一行到期徽标、30 秒到期时钟与数据区「到期」格。
 *
 * 口径（01 §3.4.1 / §3.4.3 / 02 §2.1）：
 * - `expiresAt` 为空 = 永久；解析失败按已到期处理（fail-closed，与后端一致）；
 * - 前端只做展示与派生（开关/状态/统计），判定以服务端时间为准；
 * - 倒计时向上取整：≥24h 用天、1–24h 用小时、<1h 固定「1 小时内到期」；
 * - 时钟：可见时每 30 秒重算，60 秒内到期的一次性定时器在到期瞬间重渲染。
 */
import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import type { CardFact } from '@/components/common/card-facts';
import { formatDate, formatDateTime } from '@/lib/format';

export const EXPIRY_TICK_MS = 30_000;
export const EXPIRY_SOON_MS = 60_000;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type ExpiryPreset = 'never' | '7' | '30' | '90' | '365' | 'custom';

/** 表单里的有效期：预设 + 自定义日期（本地时区 YYYY-MM-DD）。 */
export interface ExpiryFormValue {
  preset: ExpiryPreset;
  date: string;
  /**
   * 编辑态已保存的绝对时刻（归一化 ISO）。
   * 日期未改动时按原样提交，满足「不改有效期再次保存：到期时刻不变」（01 AC-01 / 02 §4.1）。
   */
  savedAt?: string | null;
}

export const EXPIRY_PRESETS: Array<{ value: ExpiryPreset; label: string; days: number }> = [
  { value: 'never', label: '永久', days: 0 },
  { value: '7', label: '7 天', days: 7 },
  { value: '30', label: '30 天', days: 30 },
  { value: '90', label: '90 天', days: 90 },
  { value: '365', label: '365 天', days: 365 },
  { value: 'custom', label: '自定义', days: 0 },
];

/** 快捷天数；永久与自定义返回 null。 */
export function expiryPresetDays(preset: ExpiryPreset): number | null {
  const found = EXPIRY_PRESETS.find((item) => item.value === preset);
  return found && found.days > 0 ? found.days : null;
}

/** 已到期判定；只有 null/undefined 表示永久，其余非法值按已到期（与后端 fail-closed 一致）。 */
export function isExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (expiresAt === null || expiresAt === undefined) return false;
  if (typeof expiresAt !== 'string') return true;
  if (!expiresAt.trim()) return true;
  const time = Date.parse(expiresAt);
  if (!Number.isFinite(time)) return true;
  return time <= now;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时区日期输入值（YYYY-MM-DD）。 */
export function localDateValue(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 自定义日期 → 浏览器本地时区当天 23:59:59.999；非法/空返回 null。 */
export function endOfLocalDay(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const value = new Date(year, month - 1, day, 23, 59, 59, 999);
  // 拒绝 13 月、40 日这类溢出的合成日期（<input type="date"> 合法，防御外部输入）。
  if (value.getFullYear() !== year || value.getMonth() !== month - 1 || value.getDate() !== day) {
    return null;
  }
  const time = value.getTime();
  return Number.isFinite(time) ? time : null;
}

/** 已保存的到期时刻一律回填「自定义 + 本地日期」，不换算成快捷项；保留原时刻用于原样提交。 */
export function expiryFormFromSaved(expiresAt?: string | null): ExpiryFormValue {
  if (!expiresAt) return { preset: 'never', date: '' };
  const time = Date.parse(expiresAt);
  if (!Number.isFinite(time)) return { preset: 'custom', date: '' };
  return { preset: 'custom', date: localDateValue(time), savedAt: new Date(time).toISOString() };
}

/** 自定义但日期为空（或非法）时的行内/顶部错误；其余情况不阻断。 */
export function expiryFormError(value: ExpiryFormValue): string {
  if (value.preset !== 'custom') return '';
  return endOfLocalDay(value.date) === null ? '请选择到期日期' : '';
}

/** 归一化后的本地时间（HH:MM），用于预览精确保留的已保存时刻。 */
export function localTimeValue(time: number): string {
  const date = new Date(time);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 自定义预设最终提交的时刻：
 * - 已保存值且日期未改 → 原绝对时刻（不改有效期再次保存不顺延）；
 * - 否则 → 所选日期当天结束。
 */
function customExpiryTime(value: ExpiryFormValue): number | null {
  if (value.savedAt) {
    const saved = Date.parse(value.savedAt);
    if (Number.isFinite(saved) && localDateValue(saved) === value.date) return saved;
  }
  return endOfLocalDay(value.date);
}

/** 保存入参：永久 null；快捷按保存时刻 + N 天；自定义按所选日期当天结束（未改动则原样）。 */
export function expiryPayload(value: ExpiryFormValue, now = Date.now()): string | null {
  if (value.preset === 'never') return null;
  const days = expiryPresetDays(value.preset);
  if (days !== null) return new Date(now + days * DAY_MS).toISOString();
  const time = customExpiryTime(value);
  return time === null ? null : new Date(time).toISOString();
}

export interface ExpiryPreview {
  text: string;
  warning: string;
}

/**
 * 编辑器预览：永久不显示；自定义显示 `将于 YYYY/MM/DD HH:MM 到期`（只选日期为 23:59，
 * 未改动的已保存值显示其真实时刻），过去日期追加警告。
 */
export function expiryPreview(value: ExpiryFormValue, now = Date.now()): ExpiryPreview | null {
  if (value.preset === 'never') return null;
  const days = expiryPresetDays(value.preset);
  if (days !== null) return { text: `保存后 ${days} 天到期`, warning: '' };
  const time = customExpiryTime(value);
  if (time === null) return null;
  return {
    text: `将于 ${formatDate(new Date(time).toISOString())} ${localTimeValue(time)} 到期`,
    warning: time <= now ? '该日期已过去，保存后立即停用。' : '',
  };
}

export interface ExpiryBadgeView {
  tone: 'warn' | 'danger';
  label: string;
  title: string;
}

/** 倒计时文案（01 §3.4.3）：≥24h 天、1–24h 小时、<1h 固定；均向上取整。 */
export function countdownLabel(remainingMs: number): string {
  if (remainingMs >= DAY_MS) return `${Math.ceil(remainingMs / DAY_MS)} 天后到期`;
  if (remainingMs >= HOUR_MS) return `${Math.ceil(remainingMs / HOUR_MS)} 小时后到期`;
  return '1 小时内到期';
}

/**
 * 卡片第一行到期徽标：
 * - 未到期且启用 → warn 倒计时；
 * - 已到期（不论开关）→ danger「到期停止」；
 * - 永久或停用且未到期 → 无。
 */
export function expiryBadgeView(
  expiresAt: string | null | undefined,
  enabled: boolean,
  now = Date.now(),
): ExpiryBadgeView | null {
  if (expiresAt === null || expiresAt === undefined) return null;
  const time = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(time)) {
    return { tone: 'danger', label: '到期停止', title: `到期时间无效：${expiresAt}` };
  }
  if (time <= now) {
    return { tone: 'danger', label: '到期停止', title: `已于 ${formatDateTime(expiresAt)} 到期` };
  }
  if (!enabled) return null;
  return {
    tone: 'warn',
    label: countdownLabel(time - now),
    title: `到期时间：${formatDateTime(expiresAt)}`,
  };
}

/** 展示用「已启用」：开关为开且本地未到期（2.1.3）。 */
export function effectiveEnabled(
  enabled: boolean,
  expiresAt: string | null | undefined,
  now = Date.now(),
): boolean {
  return enabled && !isExpired(expiresAt, now);
}

/** 数据区「到期」格：永久或 YYYY/MM/DD（13px 等宽数字，title 给完整时刻）。 */
export function expiryFact(expiresAt?: string | null): CardFact {
  if (expiresAt === null || expiresAt === undefined) return { label: '到期', value: '永久' };
  const time = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
  // 读取侧 fail-closed：库内异常值不展示成「永久」。
  if (!Number.isFinite(time)) return { label: '到期', value: '无效', title: '到期时间无效' };
  return {
    label: '到期',
    title: formatDateTime(expiresAt),
    value: (
      <span className="font-mono text-[13px] font-semibold tabular-nums">
        {formatDate(expiresAt)}
      </span>
    ),
  };
}

export function ExpiryBadge({
  id,
  expiresAt,
  enabled,
  now = Date.now(),
}: {
  id: number | string;
  expiresAt?: string | null;
  enabled: boolean;
  now?: number;
}) {
  const view = expiryBadgeView(expiresAt, enabled, now);
  if (!view) return null;
  return (
    <Badge
      tone={view.tone}
      title={view.title}
      aria-live="off"
      data-testid={`card-expiry-${id}`}
      className="shrink-0 whitespace-nowrap"
    >
      {view.label}
    </Badge>
  );
}

/** 60 秒内（不含已到期）最接近的到期时刻；没有则 null。 */
export function soonestExpiryWithin(
  expiries: ReadonlyArray<string | null | undefined>,
  now: number,
  windowMs: number,
): number | null {
  let soonest: number | null = null;
  for (const value of expiries) {
    if (!value) continue;
    const time = Date.parse(value);
    if (!Number.isFinite(time)) continue;
    if (time <= now || time > now + windowMs) continue;
    if (soonest === null || time < soonest) soonest = time;
  }
  return soonest;
}

/**
 * 到期时钟：页面可见时每 30 秒重算（后台不轮询），60 秒内到期的聚合用一次性
 * 定时器在到期瞬间重渲染；窗口重新可见时立即补一次。
 */
export function useExpiryNow(expiries: ReadonlyArray<string | null | undefined>): number {
  const key = expiries.filter((value): value is string => Boolean(value)).join('|');
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!key) return;
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNow(Date.now());
    };
    const timer = window.setInterval(tick, EXPIRY_TICK_MS);
    const onVisible = () => {
      if (!document.hidden) setNow(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [key]);
  const soonest = soonestExpiryWithin(key ? key.split('|') : [], Date.now(), EXPIRY_SOON_MS);
  React.useEffect(() => {
    if (soonest === null) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, soonest - Date.now()) + 5,
    );
    return () => window.clearTimeout(timer);
  }, [soonest]);
  return now;
}
