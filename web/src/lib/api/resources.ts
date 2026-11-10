import type {
  AiUsageResponse,
  JsonObject,
  ResourceListResponse,
  ResourceResponse,
  ResourceVersionDiff,
  ResourceVersionList,
  ValidationResponse,
} from '../api-types';
import { request, withQuery } from './client';
import { sanitizeResourceList, sanitizeResourceResponse } from './sanitize';

export const resourcesApi = {
  resources: (signal?: AbortSignal) =>
    request<ResourceListResponse>('/api/resources', { signal }).then(sanitizeResourceList),
  validateResources: (signal?: AbortSignal) =>
    request<ValidationResponse>('/api/resources/validation', { signal }),
  resource: (id: number | string, signal?: AbortSignal) =>
    request<ResourceResponse>(`/api/resources/${id}`, { signal }).then(sanitizeResourceResponse),
  availability: (id: number | string, params: JsonObject = {}) =>
    request<JsonObject>(withQuery(`/api/resources/${id}/availability`, params)),
  createResource: (input: JsonObject) =>
    request<ResourceResponse>('/api/resources', { method: 'POST', body: input }).then(
      sanitizeResourceResponse,
    ),
  importResource: (input: JsonObject) =>
    request<ResourceResponse>('/api/resources/import', { method: 'POST', body: input }).then(
      sanitizeResourceResponse,
    ),
  updateResource: (id: number | string, input: JsonObject) =>
    request<ResourceResponse>(`/api/resources/${id}`, { method: 'PUT', body: input }).then(
      sanitizeResourceResponse,
    ),
  deleteResource: (id: number | string) =>
    request<{ ok: boolean }>(`/api/resources/${id}`, { method: 'DELETE' }),
  duplicateResource: (id: number | string) =>
    request<ResourceResponse>(`/api/resources/${id}/duplicate`, { method: 'POST' }).then(
      sanitizeResourceResponse,
    ),
  syncResource: (id: number | string, input: JsonObject = {}) =>
    request<ResourceResponse>(`/api/resources/${id}/sync`, { method: 'POST', body: input }).then(
      sanitizeResourceResponse,
    ),
  resourceVersions: (id: number | string, params: JsonObject = {}) =>
    request<ResourceVersionList>(withQuery(`/api/resources/${id}/versions`, params)),
  resourceVersionDiff: (id: number | string, from: number, to: number) =>
    request<ResourceVersionDiff>(withQuery(`/api/resources/${id}/versions/diff`, { from, to })),
  restoreResourceVersion: (id: number | string, versionId: number, input: JsonObject = {}) =>
    request<ResourceResponse>(`/api/resources/${id}/versions/${versionId}/restore`, {
      method: 'POST',
      body: input,
    }).then(sanitizeResourceResponse),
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
  deleteResourceUpstreamKey: (id: number | string, keyId: number | string) =>
    request<JsonObject>(`/api/resources/${id}/ai-upstream-keys/${keyId}`, { method: 'DELETE' }),
  testAiResource: (input: JsonObject) =>
    request<JsonObject>('/api/ai/models/test', { method: 'POST', body: input }),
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
