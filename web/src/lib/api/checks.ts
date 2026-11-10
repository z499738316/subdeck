import type { BookSourceChecks, JsonObject, TvboxChecksSummary } from '../api-types';
import { request, withQuery } from './client';

export const checksApi = {
  tvboxCheckSummary: () => request<TvboxChecksSummary>('/api/tvbox-checks/summary'),
  tvboxCheckRuns: (limit = 50) =>
    request<JsonObject>(withQuery('/api/tvbox-checks/runs', { limit })),
  tvboxCheckRun: (runId: string) =>
    request<JsonObject>(`/api/tvbox-checks/runs/${encodeURIComponent(runId)}`),
  runTvboxChecks: (input: JsonObject = {}) =>
    request<JsonObject>('/api/tvbox-checks/runs', { method: 'POST', body: input }),
  cancelTvboxCheckRun: (runId: string) =>
    request<JsonObject>(`/api/tvbox-checks/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    }),
  bookSourceChecks: (params: JsonObject = {}) =>
    request<BookSourceChecks>(withQuery('/api/book-source-checks', params)),
  bookSourceCheck: (hash: string) =>
    request<JsonObject>(`/api/book-source-checks/${encodeURIComponent(hash)}`),
  bookSourceRuns: (limit = 50) =>
    request<JsonObject>(withQuery('/api/book-source-checks/runs', { limit })),
  bookSourceRun: (runId: string) =>
    request<JsonObject>(`/api/book-source-checks/runs/${encodeURIComponent(runId)}`),
  runBookSourceChecks: (scope: JsonObject = {}) =>
    request<JsonObject>('/api/book-source-checks/runs', { method: 'POST', body: { scope } }),
  cancelBookSourceRun: (runId: string) =>
    request<JsonObject>(`/api/book-source-checks/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    }),
  checkBookSource: (hash: string) =>
    request<JsonObject>(`/api/book-source-checks/${encodeURIComponent(hash)}/check`, {
      method: 'POST',
    }),
  estimateBookSourceChecks: (params: JsonObject = {}) =>
    request<JsonObject>(withQuery('/api/book-source-checks/estimate', params)),
  bookSourceAggregatePreview: (params: JsonObject = {}) =>
    request<JsonObject>(withQuery('/api/book-source-checks/aggregate-preview', params)),
};
