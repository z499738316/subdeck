import type { HostLastSample } from '../monitor-types';

/** 主机卡字段格式化（02-ui §5.4 / §10.2）：百分比、速率、容量、负载、延迟、到期、时间。 */

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 百分比：取整；缺失 —。 */
export function formatHostPercent(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return '—';
  return `${Math.round(Math.min(100, Math.max(0, value)))}%`;
}

export function hostMemoryPercent(last: HostLastSample | null): number | null {
  if (!last || !isFiniteNumber(last.memTotalBytes) || last.memTotalBytes <= 0) return null;
  if (!isFiniteNumber(last.memUsedBytes)) return null;
  return (last.memUsedBytes / last.memTotalBytes) * 100;
}

export function hostDiskPercent(last: HostLastSample | null): number | null {
  if (!last || !isFiniteNumber(last.diskTotalBytes) || last.diskTotalBytes <= 0) return null;
  if (!isFiniteNumber(last.diskUsedBytes)) return null;
  return (last.diskUsedBytes / last.diskTotalBytes) * 100;
}

/** 速率：B/s 取整，KB/s、MB/s 一位小数（1024 进制）。 */
export function hostRateParts(value: number | null | undefined): { value: string; unit: string } {
  if (!isFiniteNumber(value)) return { value: '—', unit: '' };
  const safe = Math.max(0, value);
  if (safe < 1024) return { value: String(Math.round(safe)), unit: 'B/s' };
  if (safe < 1024 * 1024) return { value: (safe / 1024).toFixed(1), unit: 'KB/s' };
  return { value: (safe / (1024 * 1024)).toFixed(1), unit: 'MB/s' };
}

export function formatHostRate(value: number | null | undefined): string {
  const parts = hostRateParts(value);
  return parts.unit ? `${parts.value} ${parts.unit}` : parts.value;
}

const CAPACITY_UNITS = [
  { unit: 'TB', scale: 1024 ** 4 },
  { unit: 'GB', scale: 1024 ** 3 },
  { unit: 'MB', scale: 1024 ** 2 },
  { unit: 'KB', scale: 1024 },
];

function capacityUnit(bytes: number): { unit: string; scale: number } {
  return CAPACITY_UNITS.find((item) => bytes >= item.scale) ?? { unit: 'B', scale: 1 };
}

function formatUnitValue(bytes: number, scale: number): string {
  if (scale === 1) return String(Math.round(bytes));
  const value = bytes / scale;
  const text = value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return text.endsWith('.0') ? text.slice(0, -2) : text;
}

export function formatHostCapacity(bytes: number | null | undefined): string {
  if (!isFiniteNumber(bytes)) return '—';
  const { unit, scale } = capacityUnit(Math.max(0, bytes));
  return `${formatUnitValue(Math.max(0, bytes), scale)} ${unit}`;
}

/** 已用 / 总量：单位跟随总量，两者同单位。 */
export function formatHostCapacityPair(
  used: number | null | undefined,
  total: number | null | undefined,
): string {
  if (!isFiniteNumber(used) || !isFiniteNumber(total) || total <= 0) return '—';
  const { unit, scale } = capacityUnit(total);
  return `${formatUnitValue(Math.max(0, used), scale)} ${unit} / ${formatUnitValue(total, scale)} ${unit}`;
}

export function formatHostLoad(load1: number | null | undefined): string {
  if (!isFiniteNumber(load1)) return '—';
  return load1.toFixed(2);
}

export function hostLoadTitle(last: HostLastSample | null): string {
  if (!last) return '负载 —';
  const pair = (value: number | null | undefined) =>
    isFiniteNumber(value) ? value.toFixed(2) : '—';
  return `1 分钟 ${pair(last.load1)} · 5 分钟 ${pair(last.load5)} · 15 分钟 ${pair(last.load15)}`;
}

export function formatHostLatency(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return '—';
  return `${Math.round(value)} ms`;
}

export function formatHostLoss(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return '—';
  return `${Math.min(100, Math.max(0, value)).toFixed(1)}%`;
}

/** 运行时长：天/小时/分钟；<60 秒「不足 1 分钟」。 */
export function formatHostUptime(seconds: number | null | undefined): string {
  if (!isFiniteNumber(seconds)) return '—';
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return '不足 1 分钟';
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  return `${minutes} 分钟`;
}

/** 相对时间：刚刚（<60 秒）、X 分钟前、X 小时前、X 天前。 */
export function formatHostRelative(value: string | null | undefined, now = Date.now()): string {
  if (!value) return '—';
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return '—';
  const seconds = Math.floor((now - time) / 1000);
  if (seconds < 60) return '刚刚';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 绝对时间：YYYY/MM/DD HH:mm。 */
export function formatHostDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const EXPIRY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatExpiryDate(value: string | null | undefined): string {
  const match = value?.match(EXPIRY_PATTERN);
  if (!match) return '—';
  return `${match[1]}/${match[2]}/${match[3]}`;
}

export interface HostExpiryInfo {
  hasValue: boolean;
  raw: string | null;
  dateText: string;
  statusText: string;
  tone: 'soft' | 'warn' | 'danger';
  days: number | null;
  title: string;
}

function utcDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/** 到期状态：按站点本地日期计算自然日差。 */
export function hostExpiryInfo(value: string | null | undefined, now = new Date()): HostExpiryInfo {
  const match = value?.match(EXPIRY_PATTERN);
  if (!match) {
    return {
      hasValue: false,
      raw: value ?? null,
      dateText: '—',
      statusText: '',
      tone: 'soft',
      days: null,
      title: '到期 —',
    };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const expiry = new Date(Date.UTC(year, month - 1, day));
  const valid =
    expiry.getUTCFullYear() === year &&
    expiry.getUTCMonth() === month - 1 &&
    expiry.getUTCDate() === day;
  if (!valid) {
    return {
      hasValue: false,
      raw: value ?? null,
      dateText: '—',
      statusText: '',
      tone: 'soft',
      days: null,
      title: '到期 —',
    };
  }
  const days = Math.round((Date.UTC(year, month - 1, day) - utcDay(now)) / 86_400_000);
  const statusText = days > 0 ? `剩 ${days} 天` : days === 0 ? '今天到期' : '已过期';
  const tone = days > 0 ? 'soft' : days === 0 ? 'warn' : 'danger';
  return {
    hasValue: true,
    raw: value ?? null,
    dateText: formatExpiryDate(value),
    statusText,
    tone,
    days,
    title: `到期 ${value}（${statusText}，按站点本地日期）`,
  };
}

const VIRT_LABELS: Record<string, string> = {
  kvm: 'KVM',
  lxc: 'LXC',
  docker: 'Docker',
  physical: '物理机',
  unknown: '未知',
};

export function hostVirtLabel(virt: string | null | undefined): string {
  if (!virt) return '—';
  return VIRT_LABELS[virt] ?? '未知';
}

export function hostGroupLabel(group: string | null | undefined): string {
  const value = group?.trim();
  return value ? value : '未分组';
}
