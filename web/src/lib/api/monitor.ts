import type {
  HostFileDownload,
  HostInstallCommand,
  HostInstallLink,
  HostItem,
  HostMetricsResponse,
  HostMutationInput,
  HostsResponse,
  MetricsRange,
  MonitorDetailResponse,
  MonitorMetricsResponse,
  MonitorItem,
  MonitorMutationInput,
  MonitorsResponse,
  StatusPageState,
} from '../api-types';
import { request, requestFile, withQuery } from './client';

/**
 * 监控 API。完整主机 token、完整监控目标、状态页 token 只能通过显式 POST 读取，
 * 且服务端会写审计；前端只允许在内存中使用，不进入 URL/持久存储。
 */
export const monitorApi = {
  hosts: () => request<HostsResponse>('/api/hosts'),
  createHost: (input: HostMutationInput) =>
    request<{ host: HostItem }>('/api/hosts', { method: 'POST', body: input }),
  updateHost: (id: number | string, input: HostMutationInput) =>
    request<{ host: HostItem }>(`/api/hosts/${id}`, { method: 'PUT', body: input }),
  deleteHost: (id: number | string, confirmName: string) =>
    request<{ ok: boolean }>(`/api/hosts/${id}`, { method: 'DELETE', body: { confirmName } }),
  rotateHostToken: (id: number | string) =>
    request<{ ok: boolean; lastRotatedAt: string | null }>(`/api/hosts/${id}/rotate`, {
      method: 'POST',
    }),
  hostToken: (id: number | string) =>
    request<{ token: string }>(`/api/hosts/${id}/token`, { method: 'POST' }),
  hostInstallCommand: (id: number | string, base: string) =>
    request<HostInstallCommand>(`/api/hosts/${id}/install-command`, {
      method: 'POST',
      body: { base },
    }),
  createHostInstallLink: (id: number | string, base: string, signal?: AbortSignal) =>
    request<HostInstallLink>(`/api/hosts/${id}/install-link`, {
      method: 'POST',
      body: { base },
      signal,
    }),
  downloadHostInstallScript: (
    id: number | string,
    base: string,
    signal?: AbortSignal,
  ): Promise<HostFileDownload> =>
    requestFile(
      `/api/hosts/${id}/install-script`,
      { headers: { 'x-subdeck-base': base }, signal },
      'subdeck-agent.sh',
    ),
  downloadHostOfflinePackage: (
    id: number | string,
    base: string,
    signal?: AbortSignal,
  ): Promise<HostFileDownload> =>
    requestFile(
      `/api/hosts/${id}/offline-package`,
      { headers: { 'x-subdeck-base': base }, signal },
      'subdeck-agent.tar.gz',
    ),

  monitors: () => request<MonitorsResponse>('/api/monitors'),
  createMonitor: (input: MonitorMutationInput) =>
    request<{ monitor: MonitorItem }>('/api/monitors', { method: 'POST', body: input }),
  updateMonitor: (id: number | string, input: MonitorMutationInput) =>
    request<{ monitor: MonitorItem }>(`/api/monitors/${id}`, { method: 'PUT', body: input }),
  deleteMonitor: (id: number | string, confirmName: string) =>
    request<{ ok: boolean }>(`/api/monitors/${id}`, { method: 'DELETE', body: { confirmName } }),
  pauseMonitor: (id: number | string) =>
    request<{ ok: boolean }>(`/api/monitors/${id}/pause`, { method: 'POST' }),
  resumeMonitor: (id: number | string) =>
    request<{ ok: boolean }>(`/api/monitors/${id}/resume`, { method: 'POST' }),
  monitorDetail: (id: number | string) => request<MonitorDetailResponse>(`/api/monitors/${id}`),
  monitorTarget: (id: number | string) =>
    request<{ target: string }>(`/api/monitors/${id}/target`, { method: 'POST' }),

  hostMetrics: (id: number | string, range: MetricsRange) =>
    request<HostMetricsResponse>(withQuery(`/api/hosts/${Number(id)}/metrics`, { range })),
  monitorMetrics: (id: number | string, range: MetricsRange) =>
    request<MonitorMetricsResponse>(withQuery(`/api/monitors/${Number(id)}/metrics`, { range })),

  statusPage: () => request<StatusPageState>('/api/monitors/status-page'),
  updateStatusPage: (input: { enabled?: boolean; tokenRequired?: boolean }) =>
    request<StatusPageState>('/api/monitors/status-page', { method: 'PUT', body: input }),
  statusPageToken: () =>
    request<{ token: string }>('/api/monitors/status-page/token', { method: 'POST' }),
  rotateStatusPageToken: () =>
    request<StatusPageState>('/api/monitors/status-page/rotate-token', { method: 'POST' }),
  resetStatusPageSlug: () =>
    request<StatusPageState>('/api/monitors/status-page/reset-slug', { method: 'POST' }),
};
