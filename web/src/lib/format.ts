const numberFormatter = new Intl.NumberFormat('zh-CN');
const compactFormatter = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const dateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return numberFormatter.format(value);
}

export function formatCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return compactFormatter.format(value);
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return dateFormatter.format(date);
}

export function formatMs(value: number): string {
  if (!value) return '—';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(2)} 秒`;
}

/** 体检运行记录的公共最小形状（书源/TVBox 同构，S6-Opt-5 D14 单副本）。 */
export interface RunLike {
  finished?: boolean;
  checked?: number;
  cancelled?: boolean;
  timedOut?: boolean;
  interrupted?: boolean;
  notStarted?: number;
  total?: number;
  durationMs?: number;
  startedAt?: string;
  finishedAt?: string;
  [key: string]: unknown;
}

export function runStatusLabel(run: RunLike | null | undefined): string {
  if (!run) return '未运行';
  if (!run.finished) return run.checked ? '进行中' : '排队中';
  if (run.cancelled) return '已取消';
  if (run.timedOut) return '超时';
  if (run.interrupted) return '已中断';
  if (run.notStarted) return '部分完成';
  return '已完成';
}

export function runProgress(run: RunLike | null | undefined): number {
  if (!run?.total) return 0;
  return Math.min(100, Math.round(((run.checked ?? 0) / run.total) * 100));
}

export function runDurationMs(run: RunLike | null | undefined): number {
  if (!run) return 0;
  if (run.durationMs) return run.durationMs;
  const start = Date.parse(run.startedAt || '');
  const end = Date.parse(run.finishedAt || '');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, end - start);
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return dateTimeFormatter.format(date);
}

export function formatRelative(value: string | null | undefined, now = Date.now()): string {
  if (!value) return '—';
  const date = new Date(value);
  const diff = date.getTime();
  if (Number.isNaN(diff)) return value;
  const seconds = Math.round((diff - now) / 1000);
  const abs = Math.abs(seconds);
  const suffix = seconds >= 0 ? '后' : '前';
  if (abs < 10) return '刚刚';
  if (abs < 60) return `${abs} 秒${suffix}`;
  if (abs < 3600) return `${Math.round(abs / 60)} 分钟${suffix}`;
  if (abs < 86400) return `${Math.round(abs / 3600)} 小时${suffix}`;
  if (abs < 86400 * 30) return `${Math.round(abs / 86400)} 天${suffix}`;
  return formatDate(value);
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} 秒`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
  if (seconds < 86400) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.round((seconds % 3600) / 60);
    // 四舍五入到 60 分时向上进位，避免输出「1 小时 60 分」。
    if (minutes === 60) return `${hours + 1} 小时`;
    return minutes ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.round((seconds % 86400) / 3600);
  // 四舍五入到 24 小时时向上进位，避免输出「1 天 24 小时」。
  if (hours === 24) return `${days + 1} 天`;
  return hours ? `${days} 天 ${hours} 小时` : `${days} 天`;
}

export function formatCountdown(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  }
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function formatCost(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (value === 0) return '$0';
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}
