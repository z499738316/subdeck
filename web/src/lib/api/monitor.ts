import type {
  B4HostInstallCommandResponse,
  B4HostInstallLinkResponse,
  B4HostListResponse,
  B4HostResponse,
  B4HostRotateResponse,
  B4HostTokenRevealResponse,
  B4MaintenanceListResponse,
  B4MaintenanceResponse,
  B4MetricsResponse,
  B4MonitorDetailResponse,
  B4MonitorListResponse,
  B4MonitorResponse,
  B4MonitorTargetRevealResponse,
  B4StatusEventListResponse,
  B4StatusEventResponse,
  B4StatusPageResponse,
  B4StatusPageTokenRevealResponse,
} from '../contracts/generated';
import type { FileResult } from './client';
import { request, requestFile } from './client';

type Id = number | string;

type MetricsRange = '1h' | '24h' | '7d' | '30d';

/** 监控域：主机/服务/状态页；完整 token/target 只通过 POST reveal 读取。 */
export const monitorApi = {
  hosts: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<B4HostListResponse>('hostsList', {
      query: {
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 50,
        q: params.q as string | undefined,
        group: params.group as string | undefined,
        status: params.status as 'online' | 'offline' | 'pending' | undefined,
        tag: params.tag as string | undefined,
        expiry: params.expiry as 'all' | 'expired' | 'within7d' | 'unset' | undefined,
        sort: params.sort as 'name' | 'cpu' | 'memory' | 'lastReport' | undefined,
      },
      signal,
    }),
  createHost: (input: Record<string, unknown>) =>
    request<B4HostResponse>('hostsCreate', { method: 'POST', body: input }),
  updateHost: (id: Id, input: Record<string, unknown>) =>
    request<B4HostResponse>('hostsUpdate', { method: 'PUT', params: { id }, body: input }),
  deleteHost: (id: Id, confirmName: string) =>
    request<void>('hostsDelete', {
      method: 'DELETE',
      params: { id },
      query: { confirmName },
    }),
  rotateHostToken: (id: Id) =>
    request<B4HostRotateResponse>('hostsRotateToken', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  hostToken: (id: Id) =>
    request<B4HostTokenRevealResponse>('hostsRevealToken', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  hostInstallCommand: (id: Id, base: string) =>
    request<B4HostInstallCommandResponse>('hostsInstallCommand', {
      method: 'POST',
      params: { id },
      body: { base },
    }),
  createHostInstallLink: (id: Id, base: string, signal?: AbortSignal) =>
    request<B4HostInstallLinkResponse>('hostsInstallLink', {
      method: 'POST',
      params: { id },
      body: { base },
      signal,
    }),
  downloadHostInstallScript: (id: Id, base: string, signal?: AbortSignal): Promise<FileResult> =>
    requestFile(
      'hostsInstallScript',
      { params: { id }, headers: { 'x-subdeck-base': base }, signal },
      'subdeck-agent.sh',
    ),
  downloadHostOfflinePackage: (id: Id, base: string, signal?: AbortSignal): Promise<FileResult> =>
    requestFile(
      'hostsOfflinePackage',
      { params: { id }, headers: { 'x-subdeck-base': base }, signal },
      'subdeck-agent.tar.gz',
    ),

  monitors: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<B4MonitorListResponse>('monitorsList', {
      query: {
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 200,
      },
      signal,
    }),
  createMonitor: (input: Record<string, unknown>) =>
    request<B4MonitorResponse>('monitorsCreate', { method: 'POST', body: input }),
  updateMonitor: (id: Id, input: Record<string, unknown>) =>
    request<B4MonitorResponse>('monitorsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  deleteMonitor: (id: Id, confirmName: string) =>
    request<void>('monitorsDelete', {
      method: 'DELETE',
      params: { id },
      query: { confirmName },
    }),
  setMonitorEnabled: (id: Id, enabled: boolean) =>
    request<B4MonitorResponse>('monitorsEnabled', {
      method: 'PUT',
      params: { id },
      body: { enabled },
    }),
  monitorDetail: (id: Id, signal?: AbortSignal) =>
    request<B4MonitorDetailResponse>('monitorsGet', { params: { id }, signal }),
  monitorTarget: (id: Id) =>
    request<B4MonitorTargetRevealResponse>('monitorsRevealTarget', {
      method: 'POST',
      params: { id },
      body: {},
    }),

  maintenanceWindows: (signal?: AbortSignal) =>
    request<B4MaintenanceListResponse>('maintenanceList', { signal }),
  createMaintenanceWindow: (input: Record<string, unknown>) =>
    request<B4MaintenanceResponse>('maintenanceCreate', { method: 'POST', body: input }),
  updateMaintenanceWindow: (id: Id, input: Record<string, unknown>) =>
    request<B4MaintenanceResponse>('maintenanceUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  endMaintenanceWindow: (id: Id, confirmTitle: string) =>
    request<B4MaintenanceResponse>('maintenanceEnd', {
      method: 'POST',
      params: { id },
      body: { confirmTitle },
    }),
  deleteMaintenanceWindow: (id: Id, confirmTitle: string) =>
    request<void>('maintenanceDelete', {
      method: 'DELETE',
      params: { id },
      query: { confirmTitle },
    }),

  statusEvents: (params: { page?: number; pageSize?: number } = {}, signal?: AbortSignal) =>
    request<B4StatusEventListResponse>('statusEventsList', {
      query: { page: params.page, pageSize: params.pageSize ?? 20 },
      signal,
    }),
  statusEvent: (id: Id, signal?: AbortSignal) =>
    request<B4StatusEventResponse>('statusEventsGet', { params: { id }, signal }),
  createStatusEvent: (input: Record<string, unknown>) =>
    request<B4StatusEventResponse>('statusEventsCreate', { method: 'POST', body: input }),
  updateStatusEvent: (id: Id, input: Record<string, unknown>) =>
    request<B4StatusEventResponse>('statusEventsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  progressStatusEvent: (id: Id, input: Record<string, unknown>) =>
    request<B4StatusEventResponse>('statusEventsProgress', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  deleteStatusEvent: (id: Id, confirmTitle: string) =>
    request<void>('statusEventsDelete', {
      method: 'DELETE',
      params: { id },
      query: { confirmTitle },
    }),

  hostMetrics: (id: Id, range: MetricsRange, step?: number, signal?: AbortSignal) =>
    request<B4MetricsResponse>('hostsMetrics', {
      params: { id },
      query: { range, step },
      signal,
    }),
  monitorMetrics: (id: Id, range: MetricsRange, step?: number, signal?: AbortSignal) =>
    request<B4MetricsResponse>('monitorsMetrics', {
      params: { id },
      query: { range, step },
      signal,
    }),

  statusPage: (signal?: AbortSignal) => request<B4StatusPageResponse>('statusPagesGet', { signal }),
  updateStatusPage: (input: { enabled: boolean; tokenRequired: boolean }) =>
    request<B4StatusPageResponse>('statusPagesUpdate', { method: 'PUT', body: input }),
  statusPageToken: () =>
    request<B4StatusPageTokenRevealResponse>('statusPagesRevealToken', {
      method: 'POST',
      body: {},
    }),
  rotateStatusPageToken: () =>
    request<B4StatusPageResponse>('statusPagesRotateToken', { method: 'POST', body: {} }),
  resetStatusPageSlug: () =>
    request<B4StatusPageResponse>('statusPagesResetSlug', { method: 'POST', body: {} }),
};
