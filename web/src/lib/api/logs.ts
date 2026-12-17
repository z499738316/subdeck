import type {
  AccessLogAttributionResponse,
  AccessLogQuery,
  AccessLogsResponse,
  AiSamplingConfigUpdate,
  AiSamplingListQuery,
  AiSamplingListResponse,
  AiSamplingSampleResponse,
  AiSamplingConfigResponse,
  AiSamplingClearResponse,
  AiUsageExportQuery,
  AiUsageKeysQuery,
  AiUsageKeysResponse,
  AiUsageQuery,
  AiUsageResponse,
  AuditExportQuery,
  AuditLogQuery,
  AuditLogsResponse,
  TrafficQuery,
  TrafficResponse,
} from '../contracts/generated';
import { request, requestFile } from './client';

/** 日志/统计：camelCase 筛选、page/pageSize、空集合 totalPages=1 由服务端保证。 */
export const logsApi = {
  accessLogs: (params: AccessLogQuery = {}, signal?: AbortSignal) =>
    request<AccessLogsResponse>('logsAccess', { query: { ...params }, signal }),
  auditLogs: (params: AuditLogQuery = {}, signal?: AbortSignal) =>
    request<AuditLogsResponse>('logsAudit', { query: { ...params }, signal }),
  auditExport: (params: AuditExportQuery = {}, signal?: AbortSignal) =>
    requestFile('logsAuditExport', { query: { ...params }, signal }, 'subdeck-audit.csv'),
  trafficStats: (params: TrafficQuery = {}, signal?: AbortSignal) =>
    request<TrafficResponse>('statsTraffic', { query: { ...params }, signal }),
  aiUsage: (params: AiUsageQuery = {}, signal?: AbortSignal) =>
    request<AiUsageResponse>('aiUsage', { query: { ...params }, signal }),
  aiUsageKeys: (params: AiUsageKeysQuery = {}, signal?: AbortSignal) =>
    request<AiUsageKeysResponse>('aiUsageKeys', { query: { ...params }, signal }),
  accessLogAttribution: (id: number | string, signal?: AbortSignal) =>
    request<AccessLogAttributionResponse>('accessLogAttribution', {
      params: { id },
      signal,
    }),
  aiUsageExport: (params: AiUsageExportQuery = {}, signal?: AbortSignal) =>
    requestFile('aiUsageExport', { query: { ...params }, signal }, 'subdeck-ai-usage.csv'),
  samplingConfig: (signal?: AbortSignal) =>
    request<AiSamplingConfigResponse>('aiSamplingConfigGet', { signal }),
  samplingUpdate: (body: AiSamplingConfigUpdate, signal?: AbortSignal) =>
    request<AiSamplingConfigResponse>('aiSamplingConfigUpdate', { method: 'PUT', body, signal }),
  samplingSamples: (params: AiSamplingListQuery = {}, signal?: AbortSignal) =>
    request<AiSamplingListResponse>('aiSamplingSampleList', { query: { ...params }, signal }),
  samplingSample: (id: number | string, signal?: AbortSignal) =>
    request<AiSamplingSampleResponse>('aiSamplingSampleGet', {
      params: { id },
      signal,
    }),
  samplingClear: (signal?: AbortSignal) =>
    request<AiSamplingClearResponse>('aiSamplingClear', { method: 'POST', body: {}, signal }),
};
