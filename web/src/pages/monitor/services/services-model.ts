import type {
  MonitorHeartbeat,
  MonitorItem,
  MonitorStatus,
  MonitorType,
  MonitorsSummary,
} from '../monitor-types';
import type { StatusChipTone } from '@/components/common/status-chip';

/** 服务 tab 的纯展示/排序/格式化模型（02-ui §6.5–§6.7、§10）。 */

export type ChipTone = StatusChipTone;

export const MONITOR_STATUSES: readonly MonitorStatus[] = [
  'up',
  'down',
  'pending',
  'paused',
  'unsupported',
];

const STATUS_LABEL: Record<MonitorStatus, string> = {
  up: '正常',
  down: '离线',
  pending: '待检测',
  paused: '暂停',
  unsupported: '环境不支持',
};

const STATUS_TONE: Record<MonitorStatus, ChipTone> = {
  up: 'success',
  down: 'danger',
  pending: 'accent',
  paused: 'neutral',
  unsupported: 'warn',
};

export function monitorStatusLabel(status: MonitorStatus): string {
  return STATUS_LABEL[status] ?? '未知';
}

export function monitorStatusTone(status: MonitorStatus): ChipTone {
  return STATUS_TONE[status] ?? 'neutral';
}

const TYPE_LABEL: Record<MonitorType, string> = {
  http: 'HTTP',
  tcp: 'TCP',
  ping: 'Ping',
};

export function monitorTypeLabel(type: MonitorType): string {
  return TYPE_LABEL[type] ?? type;
}

const ERROR_TYPE_LABEL: Record<string, string> = {
  dns: 'DNS 解析失败',
  timeout: '连接超时',
  refused: '连接被拒绝',
  reset: '连接被重置',
  tls: '证书错误',
  http_status: '状态码不符',
  content_mismatch: '响应内容不符合断言',
  slow: '响应时间超过阈值',
  redirect: '重定向异常',
  blocked_target: '目标被阻止',
  invalid_target: '目标无效',
  unknown: '未知错误',
};

/** 错误类型 → 中文标签；空串表示没有错误（列表第三行留空）。 */
export function monitorErrorLabel(errorType: string | null | undefined): string {
  if (!errorType) return '';
  return ERROR_TYPE_LABEL[errorType] ?? ERROR_TYPE_LABEL.unknown;
}

/** 表格/详情里的错误列：无错误显示 —。 */
export function monitorErrorLabelOrDash(errorType: string | null | undefined): string {
  return monitorErrorLabel(errorType) || '—';
}

export function intervalLabel(seconds: number): string {
  return `每 ${seconds} 秒`;
}

/** 可用率：两位小数；100% / 0% 省略小数；无心跳 —。 */
export function formatAvailability(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  if (rounded >= 100) return '100%';
  if (rounded <= 0) return '0%';
  return `${rounded.toFixed(2)}%`;
}

export const AVAILABILITY_TITLE = '按实际探测次数计算';

/** 响应毫秒整数、千分位；离线/待检测由调用方传 null。 */
export function formatResponseMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(value).toLocaleString('zh-CN')} ms`;
}

export interface CertificateState {
  text: string;
  tone: 'default' | 'warn' | 'danger';
}

/** 证书剩余天数：向下取整；≤30 天 warn；今天到期 warn；过期 danger；无 HTTPS —。 */
export function certificateState(
  expiresAt: string | null | undefined,
  now = Date.now(),
): CertificateState {
  if (!expiresAt) return { text: '—', tone: 'default' };
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return { text: '—', tone: 'default' };
  const diff = at - now;
  if (diff < 0) return { text: '过期', tone: 'danger' };
  const days = Math.floor(diff / 86_400_000);
  if (days === 0) return { text: '今天到期', tone: 'warn' };
  if (days <= 30) return { text: `剩余 ${days} 天`, tone: 'warn' };
  return { text: `剩余 ${days} 天`, tone: 'default' };
}

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export function monitorRelativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '—';
  const diff = Math.max(0, now - at);
  if (diff < MINUTE) return '刚刚';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} 小时前`;
  return `${Math.floor(diff / DAY)} 天前`;
}

/** 列表「最后检查」：按状态给出静态文案，否则相对时间。 */
export function lastCheckedLabel(monitor: MonitorItem, now = Date.now()): string {
  if (monitor.status === 'pending') return '等待首次探测';
  if (monitor.status === 'paused') return '暂停期间不探测';
  if (monitor.status === 'unsupported') return '未探测';
  return monitorRelativeTime(monitor.lastCheckedAt, now);
}

/** 行内响应：离线/待检测显示 —；其余显示最近一次成功响应。 */
export function rowResponseText(monitor: MonitorItem): string {
  if (monitor.status === 'down' || monitor.status === 'pending') return '—';
  return formatResponseMs(monitor.lastResponseMs);
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 心跳时间：MM/DD HH:mm[:ss]（本地时区）。 */
export function formatHeartbeatTime(iso: string | null | undefined, withSeconds = false): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const base = `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return withSeconds ? `${base}:${pad2(date.getSeconds())}` : base;
}

/** 统一按时间升序（左旧右新），最多取最近 50 条；输入顺序不敏感。 */
export function orderedHeartbeats(heartbeats: MonitorHeartbeat[]): MonitorHeartbeat[] {
  return [...heartbeats]
    .filter((item) => Number.isFinite(Date.parse(item.checkedAt)))
    .sort((a, b) => Date.parse(a.checkedAt) - Date.parse(b.checkedAt))
    .slice(-50);
}

export interface HeartbeatCounts {
  total: number;
  up: number;
  down: number;
}

export function heartbeatCounts(heartbeats: MonitorHeartbeat[]): HeartbeatCounts {
  const ordered = orderedHeartbeats(heartbeats);
  const up = ordered.filter((item) => item.status === 'up').length;
  return { total: ordered.length, up, down: ordered.length - up };
}

export function heartbeatCountsText(heartbeats: MonitorHeartbeat[]): string {
  const counts = heartbeatCounts(heartbeats);
  return `正常 ${counts.up} · 离线 ${counts.down}`;
}

/** 心跳条文本替代：正常 N，离线 M；最新时间/状态/细节。 */
export function heartbeatAriaLabel(heartbeats: MonitorHeartbeat[]): string {
  const ordered = orderedHeartbeats(heartbeats);
  if (ordered.length === 0) return '暂无心跳';
  const counts = heartbeatCounts(ordered);
  const latest = ordered[ordered.length - 1];
  const statusText = latest.status === 'up' ? '正常' : '离线';
  const detail =
    latest.status === 'up'
      ? latest.responseMs !== null
        ? `，${formatResponseMs(latest.responseMs)}`
        : ''
      : monitorErrorLabel(latest.errorType)
        ? `，${monitorErrorLabel(latest.errorType)}`
        : '';
  return `最近 ${counts.total} 次心跳：正常 ${counts.up}，离线 ${counts.down}；最新 ${formatHeartbeatTime(latest.checkedAt)} ${statusText}${detail}`;
}

export function heartbeatTitle(heartbeat: MonitorHeartbeat): string {
  const statusText = heartbeat.status === 'up' ? '正常' : '离线';
  const detail =
    heartbeat.status === 'up'
      ? formatResponseMs(heartbeat.responseMs)
      : monitorErrorLabelOrDash(heartbeat.errorType);
  return `${formatHeartbeatTime(heartbeat.checkedAt)} · ${statusText} · ${detail}`;
}

/** 最近一次成功心跳时间（详情「最后成功」）。 */
export function lastSuccessAt(monitor: MonitorItem): string | null {
  const up = [...monitor.heartbeats]
    .filter((item) => item.status === 'up' && Number.isFinite(Date.parse(item.checkedAt)))
    .sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt));
  return up[0]?.checkedAt ?? null;
}

/** 目标摘要：HTTP 只保留协议+host[:port]；TCP/Ping 去掉路径/查询。 */
export function summarizeTarget(type: MonitorType, target: string): string {
  const raw = target.trim();
  if (!raw) return '—';
  if (type === 'http') {
    try {
      const url = new URL(raw);
      const host =
        url.hostname.includes(':') && !url.hostname.startsWith('[')
          ? `[${url.hostname}]`
          : url.hostname;
      const port = url.port ? `:${url.port}` : '';
      return `${url.protocol}//${host}${port}`;
    } catch {
      return raw.split(/[?#]/)[0] ?? raw;
    }
  }
  if (type === 'tcp') return raw.split(/[/?#]/)[0] ?? raw;
  return raw.replace(/\/+$/, '');
}

export type OverallStatus = 'normal' | 'abnormal' | 'checking' | 'none';

const OVERALL_LABEL: Record<OverallStatus, string> = {
  normal: '正常',
  abnormal: '异常',
  checking: '检测中',
  none: '无可用监控',
};

const OVERALL_TONE: Record<OverallStatus, ChipTone> = {
  normal: 'success',
  abnormal: 'danger',
  checking: 'accent',
  none: 'neutral',
};

/** 整体状态优先级：离线 → 异常；待检测 → 检测中；无正常 → 无可用监控；否则正常。 */
export function overallStatusOf(
  summary: Pick<MonitorsSummary, 'total' | 'up' | 'down' | 'pending'>,
): OverallStatus {
  if (summary.total <= 0) return 'none';
  if (summary.down > 0) return 'abnormal';
  if (summary.pending > 0) return 'checking';
  if (summary.up <= 0) return 'none';
  return 'normal';
}

export function overallStatusLabel(status: OverallStatus): string {
  return OVERALL_LABEL[status];
}

export function overallStatusTone(status: OverallStatus): ChipTone {
  return OVERALL_TONE[status];
}

export const GROUP_NONE = '__none__';

export interface MonitorFilters {
  q: string;
  group: string;
  status: MonitorStatus | '';
}

export function isFilterActive(filters: MonitorFilters): boolean {
  return Boolean(filters.q.trim() || filters.group || filters.status);
}

export function filterMonitors(items: MonitorItem[], filters: MonitorFilters): MonitorItem[] {
  const query = filters.q.trim().toLowerCase();
  return items.filter((item) => {
    if (query && !`${item.name}\n${item.group}`.toLowerCase().includes(query)) return false;
    if (filters.group === GROUP_NONE && item.group) return false;
    if (filters.group && filters.group !== GROUP_NONE && item.group !== filters.group) return false;
    if (filters.status && item.status !== filters.status) return false;
    return true;
  });
}

export function groupNames(items: MonitorItem[]): string[] {
  return [...new Set(items.map((item) => item.group).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'zh-Hans-CN'),
  );
}

export type MonitorSort = 'default' | 'name' | 'lastChecked' | 'availability';

export const MONITOR_SORTS: readonly MonitorSort[] = [
  'default',
  'name',
  'lastChecked',
  'availability',
];

const STATUS_RANK: Record<MonitorStatus, number> = {
  down: 0,
  pending: 1,
  unsupported: 1,
  up: 2,
  paused: 3,
};

function byName(a: MonitorItem, b: MonitorItem): number {
  return a.name.localeCompare(b.name, 'zh-Hans-CN');
}

function timeRank(value: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
}

/** 默认：离线 → 待检测/环境不支持 → 正常 → 暂停，同状态名称升序。 */
export function sortMonitors(items: MonitorItem[], sort: MonitorSort): MonitorItem[] {
  const list = [...items];
  if (sort === 'name') {
    return list.sort(byName);
  }
  if (sort === 'lastChecked') {
    return list.sort((a, b) => {
      const diff = timeRank(b.lastCheckedAt) - timeRank(a.lastCheckedAt);
      return diff !== 0 ? diff : byName(a, b);
    });
  }
  if (sort === 'availability') {
    return list.sort((a, b) => {
      const left = a.availability24h;
      const right = b.availability24h;
      const leftMissing = left === null || !Number.isFinite(left);
      const rightMissing = right === null || !Number.isFinite(right);
      if (leftMissing && rightMissing) return byName(a, b);
      if (leftMissing) return 1;
      if (rightMissing) return -1;
      const diff = left - right;
      return diff !== 0 ? diff : byName(a, b);
    });
  }
  return list.sort((a, b) => {
    const diff = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
    return diff !== 0 ? diff : byName(a, b);
  });
}
