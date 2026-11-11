import type {
  ClientGuide,
  ClientLabelsResponse,
  ClientStatus,
  FamilyServicesResponse,
  FamilyStatus,
  JsonObject,
} from '../api-types';
import { request, withQuery } from './client';

export const servicesApi = {
  familyServices: () => request<FamilyServicesResponse>('/api/family/services'),
  familyStatus: () => request<FamilyStatus>('/api/family/status'),
  createFamilyService: (input: JsonObject) =>
    request<JsonObject>('/api/family/services', { method: 'POST', body: input }),
  updateFamilyService: (id: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/family/services/${id}`, { method: 'PUT', body: input }),
  deleteFamilyService: (id: number | string) =>
    request<{ ok: boolean }>(`/api/family/services/${id}`, { method: 'DELETE' }),
  checkFamilyService: (id: number | string) =>
    request<JsonObject>(`/api/family/services/${id}/check`, { method: 'POST' }),
  checkAllFamilyServices: () => request<JsonObject>('/api/family/check-all', { method: 'POST' }),
  familyChecks: (id: number | string, limit = 20) =>
    request<JsonObject>(withQuery(`/api/family/services/${id}/checks`, { limit })),
  saveStatusPage: (input: JsonObject) =>
    request<JsonObject>('/api/family/status-page', { method: 'PUT', body: input }),
  // 后端只解密并返回现有 token 的受保护链接，不会轮换密钥。
  statusPageLink: () => request<JsonObject>('/api/family/status-page/link', { method: 'POST' }),
  clearStatusPage: () => request<JsonObject>('/api/family/status-page/clear', { method: 'POST' }),
  setFamilyProbe: (enabled: boolean) =>
    request<JsonObject>('/api/family/probe', { method: 'PUT', body: { enabled } }),

  clientStatus: (days = 7) => request<ClientStatus>(withQuery('/api/clients/status', { days })),
  clientLabels: () => request<ClientLabelsResponse>('/api/clients/labels'),
  saveClientLabels: (labels: JsonObject[]) =>
    request<ClientLabelsResponse>('/api/clients/labels', { method: 'PUT', body: { labels } }),
  clientGuide: (type: string, id?: string) =>
    request<{ guide: ClientGuide }>(withQuery('/api/clients/guide', { type, id })).then(
      (response) => response.guide,
    ),
  copyClientGuide: (type: string, id: string | undefined, kind: string) =>
    request<JsonObject>('/api/clients/guide/copy', { method: 'POST', body: { type, id, kind } }),
};
