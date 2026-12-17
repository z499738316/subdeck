import { useCallback } from 'react';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { api } from '@/lib/api';
import type {
  AccessLogQuery,
  AiUsageKeysQuery,
  AiUsageQuery,
  AuditLogQuery,
  NotificationDeliveryListResponse,
} from '@/lib/contracts/generated';
import { invalidateByResource, queryKeys } from '@/lib/query-keys';
import {
  parseAccessPage,
  parseAiKeyUsage,
  parseAiUsage,
  parseAuditPage,
  parseNotifyPage,
} from './log-model';
import { parseAccessLogAttribution } from './attribution-model';
import { parseTraffic } from './traffic-model';

const STALE = 30_000;

export function useTraffic(range: '24h' | '7d' | '30d', enabled = true) {
  return useQuery({
    queryKey: queryKeys.traffic({ range }),
    queryFn: () => api.trafficStats({ range }),
    select: parseTraffic,
    enabled,
    staleTime: STALE,
  });
}

export function useAccessLogs(params: AccessLogQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.accessLogs(params),
    queryFn: () => api.accessLogs(params),
    select: parseAccessPage,
    enabled,
    staleTime: STALE,
  });
}

export function useAccessLogAttribution(id: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.accessLogAttribution(id),
    queryFn: () => api.accessLogAttribution(id),
    select: parseAccessLogAttribution,
    enabled,
    staleTime: STALE,
  });
}

export function useAuditLogs(params: AuditLogQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.auditLogs(params),
    queryFn: () => api.auditLogs(params),
    select: parseAuditPage,
    enabled,
    staleTime: STALE,
  });
}

export function useAiUsage(params: AiUsageQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.aiUsage(params),
    queryFn: () => api.aiUsage({ ...params }),
    select: parseAiUsage,
    enabled,
    staleTime: STALE,
  });
}

export function useAiUsageKeys(params: AiUsageKeysQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.aiUsageKeys(params),
    queryFn: () => api.aiUsageKeys({ ...params }),
    select: parseAiKeyUsage,
    enabled,
    staleTime: STALE,
  });
}

const NOTIFY_PAGE_SIZE = 20;
const NOTIFY_MAX_ROWS = 100;

/** 通知投递按 page/pageSize 增量加载，最多展示 100 条。 */
export function useNotificationDeliveries(enabled = true) {
  return useInfiniteQuery({
    queryKey: queryKeys.notificationDeliveries({ pageSize: NOTIFY_PAGE_SIZE }),
    queryFn: ({ pageParam }) =>
      api.notificationDeliveries({ page: pageParam, pageSize: NOTIFY_PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last: NotificationDeliveryListResponse) =>
      last.pagination.hasMore ? last.pagination.page + 1 : undefined,
    select: (data) => {
      const pages = data.pages.map(parseNotifyPage);
      const first = pages[0];
      return {
        items: pages.flatMap((page) => page.items).slice(0, NOTIFY_MAX_ROWS),
        total: first?.total ?? 0,
        retentionDays: first?.retentionDays ?? null,
      };
    },
    enabled,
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
    invalidateByResource(client, 'logs'),
    invalidateByResource(client, 'ai'),
    client.invalidateQueries({
      queryKey: queryKeys.notificationDeliveries({ pageSize: NOTIFY_PAGE_SIZE }),
    }),
    client.invalidateQueries({ queryKey: queryKeys.settings }),
  ]);
}

export function useRefreshLogs(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(() => invalidateAll(client), [client]);
}
