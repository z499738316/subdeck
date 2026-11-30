import type {
  AiFetchModelsResult,
  AiUsageResponse,
  JsonObject,
  ResourceListResponse,
  ResourceResponse,
  ResourceVersionDiff,
  ResourceVersionList,
  ValidationResponse,
} from '../api-types';
import { request, withQuery } from './client';

export const resourcesApi = {
  resources: (signal?: AbortSignal) => request<ResourceListResponse>('/api/resources', { signal }),
  validateResources: (signal?: AbortSignal) =>
    request<ValidationResponse>('/api/resources/validation', { signal }),
  resource: (id: number | string, signal?: AbortSignal) =>
    request<ResourceResponse>(`/api/resources/${id}`, { signal }),
  availability: (id: number | string, params: JsonObject = {}) =>
    request<JsonObject>(withQuery(`/api/resources/${id}/availability`, params)),
  createResource: (input: JsonObject) =>
    request<ResourceResponse>('/api/resources', { method: 'POST', body: input }),
  importResource: (input: JsonObject) =>
    request<ResourceResponse>('/api/resources/import', { method: 'POST', body: input }),
  updateResource: (id: number | string, input: JsonObject) =>
    request<ResourceResponse>(`/api/resources/${id}`, { method: 'PUT', body: input }),
  deleteResource: (id: number | string) =>
    request<{ ok: boolean }>(`/api/resources/${id}`, { method: 'DELETE' }),
  duplicateResource: (id: number | string) =>
    request<ResourceResponse>(`/api/resources/${id}/duplicate`, { method: 'POST' }),
  syncResource: (id: number | string, input: JsonObject = {}) =>
    request<ResourceResponse>(`/api/resources/${id}/sync`, { method: 'POST', body: input }),
  resourceVersions: (id: number | string, params: JsonObject = {}) =>
    request<ResourceVersionList>(withQuery(`/api/resources/${id}/versions`, params)),
  resourceVersionDiff: (id: number | string, from: number, to: number) =>
    request<ResourceVersionDiff>(withQuery(`/api/resources/${id}/versions/diff`, { from, to })),
  restoreResourceVersion: (id: number | string, versionId: number, input: JsonObject = {}) =>
    request<ResourceResponse>(`/api/resources/${id}/versions/${versionId}/restore`, {
      method: 'POST',
      body: input,
    }),
  resourceAiBudget: (id: number | string) => request<JsonObject>(`/api/resources/${id}/ai-budget`),
  saveResourceAiBudget: (id: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/resources/${id}/ai-budget`, { method: 'PUT', body: input }),
  resourceUpstreamKeys: (id: number | string) =>
    request<JsonObject>(`/api/resources/${id}/ai-upstream-keys`),
  addResourceUpstreamKey: (id: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/resources/${id}/ai-upstream-keys`, { method: 'POST', body: input }),
  updateResourceUpstreamKey: (id: number | string, keyId: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/resources/${id}/ai-upstream-keys/${keyId}`, {
      method: 'PUT',
      body: input,
    }),
  reorderResourceUpstreamKeys: (id: number | string, ids: Array<number | string>) =>
    request<JsonObject>(`/api/resources/${id}/ai-upstream-keys/order`, {
      method: 'PUT',
      body: { ids },
    }),
  deleteResourceUpstreamKey: (id: number | string, keyId: number | string) =>
    request<JsonObject>(`/api/resources/${id}/ai-upstream-keys/${keyId}`, { method: 'DELETE' }),
  testResourceUpstreamKey: (id: number | string, keyId: number | string, input?: JsonObject) =>
    request<JsonObject>(`/api/resources/${id}/ai-upstream-keys/${keyId}/test`, {
      method: 'POST',
      body: input,
    }),
  testAiResource: (input: JsonObject, signal?: AbortSignal) =>
    request<JsonObject>('/api/ai/models/test', { method: 'POST', body: input, signal }),
  fetchAiModels: (input: JsonObject, signal?: AbortSignal) =>
    request<AiFetchModelsResult>('/api/ai/models/fetch', {
      method: 'POST',
      body: input,
      signal,
    }),
  aiUsage: (params: JsonObject = {}) =>
    request<AiUsageResponse>(withQuery('/api/ai/usage', params)),
  previewTvbox: (input: JsonObject) =>
    request<JsonObject>('/api/tvbox/preview', { method: 'POST', body: input }),
  saveTvboxTemplates: (id: number | string, input: JsonObject = {}) =>
    request<JsonObject>(`/api/resources/${id}/tvbox-templates`, { method: 'PUT', body: input }),
  previewTvboxTemplates: (id: number | string, input: JsonObject = {}) =>
    request<JsonObject>(`/api/resources/${id}/tvbox-templates/preview`, {
      method: 'PUT',
      body: input,
    }),
};
