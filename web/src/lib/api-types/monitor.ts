/** 监控（主机 + 服务）API 类型。所有 token / 完整目标都不在列表响应中返回明文。 */

export type HostStatus = 'online' | 'offline' | 'pending';
export type HostVirt = 'kvm' | 'lxc' | 'docker' | 'physical' | 'unknown';

export interface HostLastSample {
  cpuPct: number;
  cpuCores: number | null;
  memTotalBytes: number;
  memUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  netRxTotalBytes: number;
  netTxTotalBytes: number;
  load1: number;
  load5: number;
  load15: number;
  uptimeSeconds: number;
  os: string;
  osVersion: string;
  arch: string;
  ip: string;
  virt: string | null;
  latencyMs: number | null;
  packetLossPct: number | null;
}

export interface HostSeries {
  /** 最近 60 分钟、1 分钟一个桶；缺失桶为 null。 */
  down: (number | null)[];
  up: (number | null)[];
}

/** 最近一次自动升级结果；失败原因只存枚举码，UI 负责映射中文。 */
export interface HostLastUpgrade {
  result: 'success' | 'failed';
  from: string;
  to: string;
  at: string;
  error?: string | null;
}

export interface HostItem {
  id: number;
  name: string;
  group: string;
  status: HostStatus;
  tokenHint: string;
  expiresAt: string | null;
  tags: string[];
  lastSeenAt: string | null;
  lastRotatedAt: string | null;
  agentVersion: string;
  /** 每主机自动升级开关；旧响应缺失时按关闭处理。 */
  autoUpdate: boolean;
  /** 最近一次自动升级结果；无记录为 null。 */
  lastUpgrade: HostLastUpgrade | null;
  rateUp: number | null;
  rateDown: number | null;
  last: HostLastSample | null;
  series: HostSeries;
}

export interface HostsSummary {
  total: number;
  online: number;
  offline: number;
  pending: number;
  avgCpu: number | null;
  avgMemory: number | null;
  netUp: number | null;
  netDown: number | null;
}

export interface HostsResponse {
  hosts: HostItem[];
  summary: HostsSummary;
  /** 服务端当前发布版本（x.y.z），用于判断采集器可升级；与安装命令/产物同源。 */
  agentLatestVersion: string;
}

export interface HostMutationInput {
  name?: string;
  group?: string;
  expiresAt?: string | null;
  tags?: string[];
  autoUpdate?: boolean;
}

export interface HostInstallCommand {
  root: string;
  sudo: string;
  uninstall: string;
  version: string;
}

/** 一次性短命令：链接不含 token，sudo/root 为可直接复制的完整命令文本。 */
export interface HostInstallLink {
  url: string;
  expiresAt: string;
  /** sudo 版短命令（POSIX sh）。 */
  sudo: string;
  /** root 版短命令（POSIX sh）。 */
  root: string;
  /** 兼容版短命令：root 直接执行、非 root 有 sudo 经 sudo、否则明确失败。 */
  compat: string;
  version: string;
}

export interface HostFileDownload {
  blob: Blob;
  filename: string;
}

export type MonitorType = 'http' | 'tcp' | 'ping';
export type MonitorStatus = 'pending' | 'up' | 'down' | 'paused' | 'unsupported';

export interface MonitorHeartbeat {
  status: 'up' | 'down';
  checkedAt: string;
  responseMs: number | null;
  attempts: number;
  errorType: string;
  httpStatus: number;
}

export interface MonitorItem {
  id: number;
  name: string;
  group: string;
  type: MonitorType;
  status: MonitorStatus;
  targetSummary: string;
  method: string;
  expectedStatus: number;
  intervalSeconds: number;
  timeoutSeconds: number;
  retries: number;
  notifyEnabled: boolean;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastResponseMs: number | null;
  lastErrorType: string;
  lastHttpStatus: number;
  certExpiresAt: string | null;
  availability24h: number | null;
  availability30d: number | null;
  heartbeats: MonitorHeartbeat[];
}

export interface MonitorsSummary {
  total: number;
  up: number;
  down: number;
  paused: number;
  unsupported: number;
  pending: number;
  overall: 'normal' | 'abnormal' | 'checking' | 'none';
}

export interface StatusPageState {
  enabled: boolean;
  tokenRequired: boolean;
  /** 相对路径：/status-page/<slug>。 */
  path: string;
  tokenHint: string;
}

export interface MonitorsResponse {
  monitors: MonitorItem[];
  summary: MonitorsSummary;
  pingSupported: boolean;
  notifyMissing: boolean;
  statusPage: StatusPageState;
}

export interface MonitorChartPoint {
  at: number;
  ms: number;
}

export interface MonitorLastNotification {
  result: 'success' | 'failed' | 'skipped' | 'none';
  detail: string;
  at: string | null;
}

export interface MonitorDetailResponse {
  monitor: MonitorItem;
  chart: MonitorChartPoint[];
  lastNotification: MonitorLastNotification;
}

export interface MonitorMutationInput {
  name?: string;
  type?: MonitorType;
  target?: string;
  method?: string;
  expectedStatus?: number;
  intervalSeconds?: number;
  timeoutSeconds?: number;
  retries?: number;
  group?: string;
  notifyEnabled?: boolean;
  enabled?: boolean;
  confirmTargetChange?: boolean;
}

export interface MonitorCreatedResponse {
  monitor: MonitorItem;
}

/** 长期历史查询（VictoriaMetrics）。enabled=false 表示 VM 集成关闭。 */
export type MetricsRange = '1h' | '24h' | '7d' | '30d';

/** [Unix 秒, 数值]；缺点用“无此点”表达，不用 0 填充。 */
export type MetricsPoint = [number, number];

export interface MetricsSeries {
  metric: string;
  points: MetricsPoint[];
}

export interface MetricsResponse {
  enabled: boolean;
  range: MetricsRange;
  step: number;
  /** 当前生效的 VM 延迟可见窗口（整数秒，默认 10）；滚动升级期间可能缺失。 */
  latencyOffsetSeconds?: number;
  series: MetricsSeries[];
}

export type HostMetricsResponse = MetricsResponse;
export type MonitorMetricsResponse = MetricsResponse;
