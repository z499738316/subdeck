import type {
  AccessLogQuery,
  AccessLogsResponse,
  AuditLogQuery,
  AuditLogsResponse,
  TrafficQuery,
  TrafficResponse,
} from '../contracts/generated';
import { request } from './client';

/** 日志/统计：camelCase 筛选、page/pageSize、空集合 totalPages=1 由服务端保证。 */
export const logsApi = {
  accessLogs: (params: AccessLogQuery = {}, signal?: AbortSignal) =>
    request<AccessLogsResponse>('logsAccess', { query: { ...params }, signal }),
  auditLogs: (params: AuditLogQuery = {}, signal?: AbortSignal) =>
    request<AuditLogsResponse>('logsAudit', { query: { ...params }, signal }),
  trafficStats: (params: TrafficQuery = {}, signal?: AbortSignal) =>
    request<TrafficResponse>('statsTraffic', { query: { ...params }, signal }),
};
