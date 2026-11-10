export interface TvboxRun {
  runId: string;
  trigger?: string;
  scopeMode?: string;
  scopeNames?: string[];
  startedAt?: string;
  finishedAt?: string;
  finished?: boolean;
  interrupted?: boolean;
  total?: number;
  checked?: number;
  done?: number;
  passed?: number;
  suspect?: number;
  unknown?: number;
  notStarted?: number;
  remaining?: number;
  cancelled?: boolean;
  timedOut?: boolean;
  requestCount?: number;
  durationMs?: number;
  sampleChannels?: boolean;
  liveLists?: number;
  channels?: number;
  badLines?: number;
  [key: string]: unknown;
}

export interface TvboxSummary {
  resources?: number;
  totalResources?: number;
  multiRepoResources?: number;
  targets?: number;
  pass?: number;
  suspect?: number;
  unknown?: number;
  unchecked?: number;
  lastCheckedAt?: string;
  lastRun?: TvboxRun | null;
  activeRun?: TvboxRun | null;
  parseErrors?: unknown[];
  autoEnabled?: boolean;
  templateResources?: number;
  limits?: Record<string, number>;
  [key: string]: unknown;
}

export interface TvboxCheckItem {
  id?: number;
  resourceId?: number | null;
  resourceName?: string;
  targetHash?: string;
  targetType?: string;
  targetTypeLabel?: string;
  targetName?: string;
  host?: string;
  status?: string;
  statusLabel?: string;
  reasonCode?: string;
  reasonLabel?: string;
  httpStatus?: number;
  redirects?: number;
  elapsedMs?: number;
  bodyBytes?: number;
  attempts?: number;
  channelCount?: number;
  groupCount?: number;
  badLineCount?: number;
  parseStatus?: string;
  checkedAt?: string;
  [key: string]: unknown;
}

export interface TvboxChannel {
  name?: string;
  group?: string;
  tvgId?: string;
  epg?: string;
  logo?: string;
  url?: string;
  [key: string]: unknown;
}

export interface TvboxTemplateInfo {
  resourceId: number;
  resourceName: string;
  epgTemplate?: string;
  logoTemplate?: string;
  multiRepo?: boolean;
  preview?: TvboxChannel[];
}

export interface TvboxDetail {
  run?: TvboxRun;
  checks?: TvboxCheckItem[];
  liveLists?: (TvboxCheckItem & { channels?: TvboxChannel[] })[];
  templates?: TvboxTemplateInfo[];
}

export interface TvboxTemplatePreview {
  channels?: {
    name?: string;
    group?: string;
    tvgId?: string;
    url?: string;
    logo?: string;
    epg?: string;
  }[];
  channelCount?: number;
  truncated?: boolean;
  source?: string;
  multiRepo?: boolean;
  warnings?: string[];
  resourceName?: string;
}

export function runProgress(run: TvboxRun | null | undefined): number {
  if (!run?.total) return 0;
  return Math.min(100, Math.round(((run.checked ?? 0) / run.total) * 100));
}

export function runStatusLabel(run: TvboxRun | null | undefined): string {
  if (!run) return '未运行';
  if (!run.finished) return run.checked ? '进行中' : '排队中';
  if (run.cancelled) return '已取消';
  if (run.timedOut) return '超时';
  if (run.interrupted) return '已中断';
  if (run.notStarted) return '部分完成';
  return '已完成';
}

export function runDurationMs(run: TvboxRun | null | undefined): number {
  if (!run) return 0;
  if (run.durationMs) return run.durationMs;
  const start = Date.parse(run.startedAt || '');
  const end = Date.parse(run.finishedAt || '');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, end - start);
}

export function runScopeLabel(run: TvboxRun | null | undefined): string {
  if (!run) return '—';
  if (run.scopeMode !== 'selected') return '全部 TVBox 资源';
  const names = run.scopeNames || [];
  return names.length ? `${names.join('、')}（${names.length} 个）` : '选中资源';
}
