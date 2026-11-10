import { useCallback } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/api-types';
import { queryKeys } from '@/lib/query-keys';
import { parseAccessPage, parseAiUsage, parseAuditPage, parseNotifyItems } from './log-model';
import { parseTraffic } from './traffic-model';

const STALE = 30_000;

export function useTraffic(range: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.traffic(range),
    queryFn: () => api.trafficStats({ range }),
    select: parseTraffic,
    enabled,
    staleTime: STALE,
  });
}

export function useAccessLogs(params: JsonObject, enabled = true) {
  return useQuery({
    queryKey: queryKeys.accessLogs(JSON.stringify(params)),
    queryFn: () => api.accessLogs(params),
    select: parseAccessPage,
    enabled,
    staleTime: STALE,
  });
}

export function useAuditLogs(params: JsonObject, enabled = true) {
  return useQuery({
    queryKey: queryKeys.auditLogs(JSON.stringify(params)),
    queryFn: () => api.auditLogs(params),
    select: parseAuditPage,
    enabled,
    staleTime: STALE,
  });
}

export function useAiUsage(params: JsonObject, enabled = true) {
  return useQuery({
    queryKey: queryKeys.aiUsage(JSON.stringify(params)),
    queryFn: () => api.aiUsage(params),
    select: parseAiUsage,
    enabled,
    staleTime: STALE,
  });
}

export function useNotificationDeliveries() {
  return useQuery({
    queryKey: queryKeys.notificationDeliveries,
    queryFn: () => api.notificationDeliveries(),
    select: (data) => parseNotifyItems(data.items),
    staleTime: STALE,
  });
}

export function useSettingsQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => api.settings(signal),
    enabled,
    staleTime: STALE,
  });
}

async function invalidateAll(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: ['stats', 'traffic'] }),
    client.invalidateQueries({ queryKey: ['logs'] }),
    client.invalidateQueries({ queryKey: ['ai', 'usage'] }),
    client.invalidateQueries({ queryKey: queryKeys.notificationDeliveries }),
    client.invalidateQueries({ queryKey: queryKeys.settings }),
  ]);
}

export function useRefreshLogs(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(() => invalidateAll(client), [client]);
}
