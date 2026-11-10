import type { JsonObject, PagedLogs, TrafficStats } from '../api-types';
import { request, withQuery } from './client';

export const logsApi = {
  trafficStats: (params: JsonObject = {}) =>
    request<TrafficStats>(withQuery('/api/stats/traffic', params)),
  accessLogs: (params: JsonObject = {}) =>
    request<PagedLogs<JsonObject>>(withQuery('/api/logs/access', params)),
  auditLogs: (params: JsonObject = {}) =>
    request<PagedLogs<JsonObject>>(withQuery('/api/logs/audit', params)),
};
