import type {
  BookSourceAggregateResponse,
  BookSourceDetailResponse,
  BookSourceEstimateResponse,
  BookSourceListResponse,
  BookSourceSingleResponse,
  CheckRunCreateRequest,
  CheckRunListResponse,
  CheckRunResponse,
  SubscriptionOverviewResponse,
  TvboxSummaryResponse,
} from '../contracts/generated';
import type { FileResult } from './client';
import { request, requestFile } from './client';

type Scope = Record<string, unknown>;

function bookSourceQuery(params: Record<string, unknown>) {
  return {
    status: params.status as 'all' | 'pass' | 'suspect' | 'unknown' | 'unchecked' | undefined,
    collectionId: params.collectionId as number | undefined,
    q: params.q as string | undefined,
    page: params.page as number | undefined,
    pageSize: params.pageSize as number | undefined,
  };
}

/** 体检域：统一 check-runs 作业 + 订阅概览/详情 + 书源/TVBox 查看与预估。 */
export const checksApi = {
  checkRun: (id: string, signal?: AbortSignal) =>
    request<CheckRunResponse>('checkRunGet', { params: { id }, signal }),
  createCheckRun: (input: CheckRunCreateRequest, signal?: AbortSignal) =>
    request<CheckRunResponse>('checkRunCreate', { method: 'POST', body: input, signal }),
  cancelCheckRun: (id: string) =>
    request<CheckRunResponse>('checkRunCancel', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  exportCheckRun: (
    id: string,
    status: 'all' | 'pass' | 'suspect' | 'unknown' = 'all',
  ): Promise<FileResult> =>
    requestFile(
      'checkRunExport',
      { params: { id }, query: { format: 'csv', status } },
      'check-run.csv',
    ),

  subscriptionChecks: (params: Record<string, unknown> = {}) =>
    request<SubscriptionOverviewResponse>('subscriptionCheckOverview', {
      query: {
        status: params.status as 'all' | 'ok' | 'failed' | 'unknown' | 'local' | undefined,
        q: params.q as string | undefined,
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 50,
      },
    }),
  runSubscriptionCheck: (id: string) =>
    request<CheckRunResponse>('checkRunCreate', {
      method: 'POST',
      body: { type: 'subscription', scope: { mode: 'selected', subscriptionIds: [id] } },
    }),

  tvboxCheckSummary: (signal?: AbortSignal) =>
    request<TvboxSummaryResponse>('tvboxCheckSummary', { signal }),
  checkRuns: (params: Record<string, unknown> = {}) =>
    request<CheckRunListResponse>('checkRunList', {
      query: {
        type: params.type as 'subscription' | 'book-source' | 'tvbox' | undefined,
        status: params.status as
          'all' | 'queued' | 'running' | 'finished' | 'failed' | 'cancelled' | undefined,
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 50,
      },
    }),
  tvboxCheckRuns: (params: number | Record<string, unknown> = {}) =>
    request<CheckRunListResponse>('checkRunList', {
      query: {
        type: 'tvbox',
        ...(typeof params === 'number'
          ? { pageSize: Math.min(200, Math.max(1, params)) }
          : {
              page: params.page as number | undefined,
              pageSize: (params.pageSize as number | undefined) ?? 50,
            }),
      },
    }),
  tvboxCheckRun: (runId: string) =>
    request<CheckRunResponse>('checkRunGet', { params: { id: runId } }),
  runTvboxChecks: (input: Scope = {}) =>
    request<CheckRunResponse>('checkRunCreate', {
      method: 'POST',
      body: { type: 'tvbox', scope: input },
    }),
  cancelTvboxCheckRun: (runId: string) =>
    request<CheckRunResponse>('checkRunCancel', {
      method: 'POST',
      params: { id: runId },
      body: {},
    }),

  bookSourceChecks: (params: Record<string, unknown> = {}) =>
    request<BookSourceListResponse>('bookSourceCheckList', { query: bookSourceQuery(params) }),
  bookSourceCheck: (hash: string, signal?: AbortSignal) =>
    request<BookSourceDetailResponse>('bookSourceCheckDetail', { params: { hash }, signal }),
  bookSourceRuns: (params: number | Record<string, unknown> = {}) =>
    request<CheckRunListResponse>('checkRunList', {
      query: {
        type: 'book-source',
        ...(typeof params === 'number'
          ? { pageSize: Math.min(200, Math.max(1, params)) }
          : {
              page: params.page as number | undefined,
              pageSize: (params.pageSize as number | undefined) ?? 50,
            }),
      },
    }),
  runBookSourceChecks: (scope: Scope = {}) =>
    request<CheckRunResponse>('checkRunCreate', {
      method: 'POST',
      body: { type: 'book-source', scope },
    }),
  cancelBookSourceRun: (runId: string) =>
    request<CheckRunResponse>('checkRunCancel', {
      method: 'POST',
      params: { id: runId },
      body: {},
    }),
  checkBookSource: (hash: string) =>
    request<BookSourceSingleResponse>('bookSourceCheckSingle', {
      method: 'POST',
      params: { hash },
      body: {},
    }),
  estimateBookSourceChecks: (params: Record<string, unknown> = {}) =>
    request<BookSourceEstimateResponse>('bookSourceCheckEstimate', {
      query: {
        mode: params.mode as 'all' | 'selected' | undefined,
        resourceIds: Array.isArray(params.resourceIds)
          ? (params.resourceIds as number[])
          : undefined,
      },
    }),
  bookSourceAggregatePreview: (params: Record<string, unknown> = {}) =>
    request<BookSourceAggregateResponse>('bookSourceCheckAggregatePreview', {
      query: {
        mode: params.mode as 'all' | 'selected' | undefined,
        resourceIds: Array.isArray(params.resourceIds)
          ? (params.resourceIds as number[])
          : undefined,
        healthFilter: params.healthFilter as 'all' | 'reachable' | undefined,
      },
    }),
};
