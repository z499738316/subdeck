export type BookSourceStatus = 'pass' | 'suspect' | 'unknown' | 'unchecked' | 'disabled';

export interface BookSourceCollectionRef {
  id?: number;
  name?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface BookSourceItem {
  hash: string;
  name: string;
  group?: string;
  host?: string;
  collections?: BookSourceCollectionRef[];
  disabled?: boolean;
  status: string;
  statusLabel?: string;
  reasonCode?: string;
  reasonLabel?: string;
  stage?: string;
  probeLevel?: string;
  httpStatusL1?: number;
  httpStatusL2?: number;
  attemptsL1?: number;
  attemptsL2?: number;
  redirects?: number;
  elapsedMs?: number;
  bodyBytes?: number;
  truncated?: boolean;
  checkedAt?: string;
  trigger?: string;
  expired?: boolean;
  probeable?: boolean;
  singleLimited?: boolean;
  singleCheckNextAllowedAt?: string;
  [key: string]: unknown;
}

export interface BookSourceHistoryEntry {
  id: number;
  status: string;
  statusLabel?: string;
  reasonCode?: string;
  reasonLabel?: string;
  probeLevel?: string;
  elapsedMs?: number;
  checkedAt?: string;
  trigger?: string;
  httpStatusL1?: number;
  httpStatusL2?: number;
}

export interface BookSourceRateLimit {
  limited: boolean;
  retryAfterSeconds: number;
  nextAllowedAt: string;
}

export interface BookSourceRun {
  runId: string;
  trigger?: string;
  scopeMode?: string;
  scopeNames?: string[];
  startedAt?: string;
  finishedAt?: string;
  finished?: boolean;
  total?: number;
  checked?: number;
  passed?: number;
  suspect?: number;
  unknown?: number;
  notStarted?: number;
  cancelled?: boolean;
  timedOut?: boolean;
  interrupted?: boolean;
  requestCount?: number;
  durationMs?: number;
  statusLabel?: string;
  [key: string]: unknown;
}

export interface BookSourceSummary {
  collections?: number;
  enabledCollections?: number;
  sourceTotal?: number;
  probeableTotal?: number;
  disabledSources?: number;
  passed?: number;
  suspect?: number;
  unknown?: number;
  unchecked?: number;
  expired?: number;
  lastCheckedAt?: string;
  parseErrorCount?: number;
  parseErrors?: { id?: number; name?: string; reason?: string }[];
  autoEnabled?: boolean;
  autoIntervalHours?: number;
  lastRun?: BookSourceRun | null;
  lastFinishedRun?: BookSourceRun | null;
  [key: string]: unknown;
}

export interface BookSourceOverview {
  summary: BookSourceSummary;
  items: BookSourceItem[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  collections: BookSourceCollectionRef[];
  activeRun: BookSourceRun | null;
  rateLimit: BookSourceRateLimit;
  limits: {
    maxSources?: number;
    maxRequests?: number;
    concurrency?: number;
    hostIntervalMs?: number;
    requestTimeoutMs?: number;
    sourceBudgetMs?: number;
    runBudgetMs?: number;
    [key: string]: number | undefined;
  };
}

export interface BookSourceEstimate {
  mode?: string;
  resourceIds?: number[];
  collections?: BookSourceCollectionRef[];
  total: number;
  remaining: number;
  limitedTo: number;
  disabledSources: number;
  parseErrorCount: number;
  rateLimit: BookSourceRateLimit;
  activeRun: BookSourceRun | null;
  [key: string]: unknown;
}

export interface BookSourceDetail extends BookSourceItem {
  history?: BookSourceHistoryEntry[];
  singleRateLimit?: BookSourceRateLimit;
}

export interface BookSourceStats {
  collections: number;
  sourceTotal: number;
  passed: number;
  suspect: number;
  unknown: number;
  unchecked: number;
  expired: number;
  parseErrorCount: number;
}

export function summaryStats(summary: BookSourceSummary): BookSourceStats {
  return {
    collections: summary.collections ?? 0,
    sourceTotal: summary.sourceTotal ?? 0,
    passed: summary.passed ?? 0,
    suspect: summary.suspect ?? 0,
    unknown: summary.unknown ?? 0,
    unchecked: summary.unchecked ?? 0,
    expired: summary.expired ?? 0,
    parseErrorCount: summary.parseErrorCount ?? 0,
  };
}

export function runStatusLabel(run: BookSourceRun | null | undefined): string {
  if (!run) return '未运行';
  if (!run.finished) return run.checked ? '进行中' : '排队中';
  if (run.cancelled) return '已取消';
  if (run.timedOut) return '超时';
  if (run.interrupted) return '已中断';
  if (run.notStarted) return '部分完成';
  return '已完成';
}

export function runProgress(run: BookSourceRun | null | undefined): number {
  if (!run?.total) return 0;
  return Math.min(100, Math.round(((run.checked ?? 0) / run.total) * 100));
}

export function runDurationMs(run: BookSourceRun | null | undefined): number {
  if (!run) return 0;
  if (run.durationMs) return run.durationMs;
  const start = Date.parse(run.startedAt || '');
  const end = Date.parse(run.finishedAt || '');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, end - start);
}

export function statusTone(status: string): 'ok' | 'warn' | 'error' | 'idle' | 'busy' {
  if (status === 'pass') return 'ok';
  if (status === 'suspect') return 'warn';
  if (status === 'unknown' || status === 'unchecked') return 'busy';
  return 'idle';
}

export function rateLimitLabel(limit: BookSourceRateLimit | null | undefined): string {
  if (!limit?.limited) return '可立即体检';
  return `限速中，约 ${Math.max(1, limit.retryAfterSeconds)} 秒后可再次发起`;
}
