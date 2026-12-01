import type {
  AggregateListResponse,
  AggregateResponse,
  JsonObject,
  SubStoreOverview,
  SubscriptionChecks,
} from '../api-types';
import { request, withQuery } from './client';
import { sanitizeAggregateList, sanitizeAggregateResponse } from './sanitize';

export const aggregatesApi = {
  aggregates: (signal?: AbortSignal) =>
    request<AggregateListResponse>('/api/aggregates', { signal }).then(sanitizeAggregateList),
  aggregate: (id: number | string, signal?: AbortSignal) =>
    request<AggregateResponse>(`/api/aggregates/${id}`, { signal }).then(sanitizeAggregateResponse),
  createAggregate: (input: JsonObject) =>
    request<AggregateResponse>('/api/aggregates', { method: 'POST', body: input }).then(
      sanitizeAggregateResponse,
    ),
  updateAggregate: (id: number | string, input: JsonObject) =>
    request<AggregateResponse>(`/api/aggregates/${id}`, { method: 'PUT', body: input }).then(
      sanitizeAggregateResponse,
    ),
  setAggregateEnabled: (id: number | string, enabled: boolean) =>
    request<AggregateResponse>(`/api/aggregates/${id}/enabled`, {
      method: 'PATCH',
      body: { enabled },
    }).then(sanitizeAggregateResponse),
  deleteAggregate: (id: number | string) =>
    request<{ ok: boolean }>(`/api/aggregates/${id}`, { method: 'DELETE' }),
  clearAggregateContentCache: (id: number | string) =>
    request<{ ok: boolean; cleared: number }>(`/api/aggregates/${id}/content-cache`, {
      method: 'DELETE',
    }),
  previewAggregate: (input: JsonObject) =>
    request<JsonObject>('/api/aggregates/preview', { method: 'POST', body: input }),
  aggregateProfilePreview: (id: number | string) =>
    request<JsonObject>(`/api/aggregates/${id}/profile/preview`),
  aggregateVersions: (id: number | string, params: JsonObject = {}) =>
    request<JsonObject>(withQuery(`/api/aggregates/${id}/profile/versions`, params)),
  aggregateVersionDiff: (id: number | string, from: number, to: number) =>
    request<JsonObject>(withQuery(`/api/aggregates/${id}/profile/versions/diff`, { from, to })),
  restoreAggregateVersion: (id: number | string, versionId: number, input: JsonObject = {}) =>
    request<JsonObject>(`/api/aggregates/${id}/profile/versions/${versionId}/restore`, {
      method: 'POST',
      body: input,
    }),
  aggregateAiBudget: (id: number | string) =>
    request<JsonObject>(`/api/aggregates/${id}/ai-budget`),
  saveAggregateAiBudget: (id: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/aggregates/${id}/ai-budget`, { method: 'PUT', body: input }),

  substoreOverview: () => request<SubStoreOverview>('/api/substore/overview'),
  subscriptions: () => request<{ items: JsonObject[] }>('/api/substore/subscriptions'),
  subscription: (name: string) =>
    request<JsonObject>(`/api/substore/subscriptions/${encodeURIComponent(name)}`),
  createSubscription: (input: JsonObject) =>
    request<JsonObject>('/api/substore/subscriptions', { method: 'POST', body: input }),
  updateSubscription: (name: string, input: JsonObject) =>
    request<JsonObject>(`/api/substore/subscriptions/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: input,
    }),
  deleteSubscription: (name: string) =>
    request<JsonObject>(`/api/substore/subscriptions/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  setSubscriptionEnabled: (name: string, enabled: boolean) =>
    request<JsonObject>(`/api/substore/subscriptions/${encodeURIComponent(name)}/enabled`, {
      method: 'PATCH',
      body: { enabled },
    }),
  previewSubscription: (input: JsonObject) =>
    request<JsonObject>('/api/substore/subscriptions/preview', { method: 'POST', body: input }),
  subscriptionLink: (name: string, input: JsonObject = {}) =>
    request<JsonObject>(`/api/substore/subscriptions/${encodeURIComponent(name)}/link`, {
      method: 'POST',
      body: input,
    }),

  subscriptionChecks: () => request<SubscriptionChecks>('/api/subscription-checks'),
  subscriptionCheck: (name: string) =>
    request<JsonObject>(`/api/subscription-checks/${encodeURIComponent(name)}`),
  runSubscriptionCheck: (name: string) =>
    request<JsonObject>(`/api/subscription-checks/${encodeURIComponent(name)}/run`, {
      method: 'POST',
    }),
  runAllSubscriptionChecks: () =>
    request<JsonObject>('/api/subscription-checks/run-all', { method: 'POST' }),
  subscriptionCheckRun: (runId: string) =>
    request<JsonObject>(`/api/subscription-checks/run/${encodeURIComponent(runId)}`),
};
