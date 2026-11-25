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

export { runDurationMs, runProgress, runStatusLabel } from '@/lib/format';

export function runScopeLabel(run: TvboxRun | null | undefined): string {
  if (!run) return '—';
  if (run.scopeMode !== 'selected') return '全部 TVBox 资源';
  const names = run.scopeNames || [];
  return names.length ? `${names.join('、')}（${names.length} 个）` : '选中资源';
}
