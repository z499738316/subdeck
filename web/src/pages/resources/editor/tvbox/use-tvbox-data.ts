import { useQuery } from '@tanstack/react-query';
import type {
  CheckRunListResponse,
  CheckRunView,
  TvboxSummaryResponse,
} from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import type { TvboxDetail, TvboxRun, TvboxSummary } from './types';

const RUN_STATUS_LABELS: Record<CheckRunView['status'], string> = {
  queued: '排队中',
  running: '进行中',
  finished: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** 统一 check-runs 作业 → TVBox 面板运行视图（只做字段投影，不改语义）。 */
export function toTvboxRun(run: CheckRunView): TvboxRun {
  const summary = run.summary;
  return {
    runId: run.id,
    scopeMode: run.scope.mode,
    scopeNames: [],
    startedAt: run.startedAt ?? undefined,
    finishedAt: run.finishedAt ?? undefined,
    finished: run.status === 'finished' || run.status === 'failed' || run.status === 'cancelled',
    total: run.progress.total,
    checked: run.progress.checked,
    remaining: run.progress.remaining,
    passed: summary.passed,
    suspect: summary.suspect,
    unknown: summary.unknown,
    notStarted: summary.notStarted,
    cancelled: run.status === 'cancelled',
    timedOut: run.error?.code === 'check_run_timeout',
    interrupted: run.error?.code === 'check_run_interrupted',
    requestCount: summary.requestCount,
    durationMs: summary.durationMs,
    sampleChannels: summary.sampleChannels,
    liveLists: summary.liveLists,
    channels: summary.channels,
    badLines: summary.badLines,
    statusLabel: RUN_STATUS_LABELS[run.status],
  };
}

function asRun(value: unknown): TvboxRun | null {
  if (!value || typeof value !== 'object') return null;
  return toTvboxRun(value as CheckRunView);
}

function summaryOf(data: TvboxSummaryResponse['data']): TvboxSummary {
  return {
    ...data,
    lastRun: asRun(data.lastRun),
    activeRun: asRun(data.activeRun),
  };
}

export function useTvboxSummary() {
  return useQuery({
    queryKey: queryKeys.tvboxCheckSummary,
    queryFn: async () => summaryOf((await api.tvboxCheckSummary()).data),
    refetchInterval: (query) => (query.state.data?.activeRun ? 2000 : false),
  });
}

export const TVBOX_RUN_HISTORY_PAGE_SIZE = 50;

export interface TvboxRunPage {
  items: TvboxRun[];
  pagination: CheckRunListResponse['pagination'];
}

export function useTvboxRuns(enabled: boolean, page = 1) {
  return useQuery({
    queryKey: queryKeys.tvboxCheckRunsList({ page, pageSize: TVBOX_RUN_HISTORY_PAGE_SIZE }),
    queryFn: async (): Promise<TvboxRunPage> => {
      const response = await api.tvboxCheckRuns({ page, pageSize: TVBOX_RUN_HISTORY_PAGE_SIZE });
      return { items: response.data.map(toTvboxRun), pagination: response.pagination };
    },
    enabled,
  });
}

export function useTvboxDetail(runId: string | null) {
  return useQuery({
    queryKey: queryKeys.checkRun(runId ?? ''),
    queryFn: async (): Promise<TvboxDetail> => {
      const response = await api.tvboxCheckRun(runId ?? '');
      const run = response.data;
      return {
        run: toTvboxRun(run),
        parseErrors: run.summary.parseErrors ?? [],
        skipped: run.summary.skippedResources ?? [],
      };
    },
    enabled: Boolean(runId),
    refetchInterval: (query) =>
      query.state.data?.run && !query.state.data.run.finished ? 2000 : false,
  });
}
