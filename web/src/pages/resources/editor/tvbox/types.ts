import type { CheckRunView } from '@/lib/contracts/generated';

/** check-runs 汇总里的单条问题（解析失败/跳过）。 */
export type TvboxRunIssue = NonNullable<CheckRunView['summary']['parseErrors']>[number];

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
  passed?: number;
  suspect?: number;
  unknown?: number;
  unchecked?: number;
  lastCheckedAt?: string;
  lastRun?: TvboxRun | null;
  activeRun?: TvboxRun | null;
  parseErrors?: TvboxRunIssue[];
  autoEnabled?: boolean;
  templateResources?: number;
  limits?: Record<string, number | undefined>;
  [key: string]: unknown;
}

export interface TvboxTemplateInfo {
  resourceId: number;
  resourceName: string;
  epgTemplate?: string;
  logoTemplate?: string;
  multiRepo?: boolean;
}

export interface TvboxDetail {
  run: TvboxRun;
  /** 解析失败/跳过的资源（契约只有汇总，没有逐目标 checks）。 */
  parseErrors: TvboxRunIssue[];
  skipped: TvboxRunIssue[];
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
