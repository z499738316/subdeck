import { useQuery } from '@tanstack/react-query';
import type {
  BookSourceListResponse,
  CheckRunListResponse,
  CheckRunView,
} from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/types';
import { queryKeys } from '@/lib/query-keys';
import type {
  BookSourceDetail,
  BookSourceEstimate,
  BookSourceItem,
  BookSourceOverview,
  BookSourceRun,
  BookSourceSummary,
} from './types';

const RUN_STATUS_LABELS: Record<CheckRunView['status'], string> = {
  queued: '排队中',
  running: '进行中',
  finished: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** 统一 check-runs 作业 → 书源面板运行视图（只做字段投影，不改语义）。 */
export function toBookSourceRun(run: CheckRunView): BookSourceRun {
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
    passed: summary.passed,
    suspect: summary.suspect,
    unknown: summary.unknown,
    notStarted: summary.notStarted,
    cancelled: run.status === 'cancelled',
    timedOut: run.error?.code === 'check_run_timeout',
    interrupted: run.error?.code === 'check_run_interrupted',
    requestCount: summary.requestCount,
    durationMs: summary.durationMs,
    statusLabel: RUN_STATUS_LABELS[run.status],
  };
}

function asRun(value: unknown): BookSourceRun | null {
  if (!value || typeof value !== 'object') return null;
  return toBookSourceRun(value as CheckRunView);
}

function overviewOf(response: BookSourceListResponse): BookSourceOverview {
  const summary = response.meta.summary;
  const projected: BookSourceSummary = {
    ...summary,
    lastRun: asRun(summary.lastRun),
    lastFinishedRun: asRun(summary.lastFinishedRun),
  };
  const pagination = response.pagination;
  return {
    summary: projected,
    items: response.data.map((item): BookSourceItem => item),
    page: pagination.page,
    pageSize: pagination.pageSize,
    total: pagination.total,
    pageCount: pagination.totalPages,
    collections: response.meta.collections,
    activeRun: asRun(response.meta.activeRun),
    rateLimit: response.meta.rateLimit,
    limits: response.meta.limits,
  };
}

export function useBookSourceOverview(params: JsonObject, enabled = true) {
  return useQuery({
    queryKey: queryKeys.bookSourceChecks(params),
    queryFn: async () => overviewOf(await api.bookSourceChecks(params)),
    enabled,
    refetchInterval: (query) => (query.state.data?.activeRun ? 2000 : false),
  });
}

export function useBookSourceEstimate(open: boolean, scope: JsonObject) {
  return useQuery({
    queryKey: queryKeys.bookSourceEstimate(scope),
    queryFn: async (): Promise<BookSourceEstimate> => {
      const response = await api.estimateBookSourceChecks(scope);
      return { ...response.data, activeRun: asRun(response.data.activeRun) };
    },
    enabled: open,
  });
}

export function useBookSourceDetail(hash: string | null) {
  return useQuery({
    queryKey: queryKeys.bookSourceDetail(hash ?? ''),
    queryFn: async (): Promise<BookSourceDetail> => {
      const response = await api.bookSourceCheck(hash ?? '');
      return {
        ...response.data.item,
        history: response.data.history.map((entry, index) => ({
          ...entry,
          id: entry.id ?? -(index + 1),
        })),
        singleRateLimit: response.data.singleRateLimit,
      };
    },
    enabled: Boolean(hash),
  });
}

export const RUN_HISTORY_PAGE_SIZE = 50;

export interface BookSourceRunPage {
  items: BookSourceRun[];
  pagination: CheckRunListResponse['pagination'];
}

export function useBookSourceRuns(enabled: boolean, page = 1) {
  return useQuery({
    queryKey: queryKeys.bookSourceRunsList({ page, pageSize: RUN_HISTORY_PAGE_SIZE }),
    queryFn: async (): Promise<BookSourceRunPage> => {
      const response = await api.bookSourceRuns({ page, pageSize: RUN_HISTORY_PAGE_SIZE });
      return { items: response.data.map(toBookSourceRun), pagination: response.pagination };
    },
    enabled,
  });
}
