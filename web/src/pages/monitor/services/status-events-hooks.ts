import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/** 事件与维护窗口查询/写入：打开对话框时请求，变更后只失效本域查询。 */

const EVENTS_PAGE_SIZE = 20;

function useStatusEventsQueries(open: boolean, page: number) {
  const eventsQuery = useQuery({
    queryKey: queryKeys.statusEvents({ page }),
    queryFn: () => api.statusEvents({ page, pageSize: EVENTS_PAGE_SIZE }),
    enabled: open,
    staleTime: 15_000,
  });
  const windowsQuery = useQuery({
    queryKey: queryKeys.maintenanceWindows,
    queryFn: async () => (await api.maintenanceWindows()).data,
    enabled: open,
    staleTime: 15_000,
  });
  return { eventsQuery, windowsQuery };
}

function useInvalidateStatusEvents() {
  const client = useQueryClient();
  return useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['monitor', 'status-events'] }),
      client.invalidateQueries({ queryKey: queryKeys.maintenanceWindows }),
      client.invalidateQueries({ queryKey: queryKeys.monitors() }),
    ]);
  }, [client]);
}

function useStatusEventMutations(invalidateAll: () => Promise<void>) {
  const createEvent = useCallback(
    async (input: Record<string, unknown>) => {
      await api.createStatusEvent(input);
      await invalidateAll();
    },
    [invalidateAll],
  );
  const updateEvent = useCallback(
    async (id: number, input: Record<string, unknown>) => {
      await api.updateStatusEvent(id, input);
      await invalidateAll();
    },
    [invalidateAll],
  );
  const progressEvent = useCallback(
    async (id: number, input: Record<string, unknown>) => {
      await api.progressStatusEvent(id, input);
      await invalidateAll();
    },
    [invalidateAll],
  );
  const deleteEvent = useCallback(
    async (id: number, confirmTitle: string) => {
      await api.deleteStatusEvent(id, confirmTitle);
      await invalidateAll();
    },
    [invalidateAll],
  );
  return { createEvent, updateEvent, progressEvent, deleteEvent };
}

function useMaintenanceMutations(invalidateAll: () => Promise<void>) {
  const createWindow = useCallback(
    async (input: Record<string, unknown>) => {
      await api.createMaintenanceWindow(input);
      await invalidateAll();
    },
    [invalidateAll],
  );
  const updateWindow = useCallback(
    async (id: number, input: Record<string, unknown>) => {
      await api.updateMaintenanceWindow(id, input);
      await invalidateAll();
    },
    [invalidateAll],
  );
  const endWindow = useCallback(
    async (id: number, confirmTitle: string) => {
      await api.endMaintenanceWindow(id, confirmTitle);
      await invalidateAll();
    },
    [invalidateAll],
  );
  const deleteWindow = useCallback(
    async (id: number, confirmTitle: string) => {
      await api.deleteMaintenanceWindow(id, confirmTitle);
      await invalidateAll();
    },
    [invalidateAll],
  );
  return { createWindow, updateWindow, endWindow, deleteWindow };
}

export function useStatusEventsData(open: boolean, page: number) {
  const { eventsQuery, windowsQuery } = useStatusEventsQueries(open, page);
  const invalidateAll = useInvalidateStatusEvents();
  const eventMutations = useStatusEventMutations(invalidateAll);
  const windowMutations = useMaintenanceMutations(invalidateAll);
  return {
    eventsQuery,
    windowsQuery,
    events: eventsQuery.data?.data ?? [],
    eventsTotal: eventsQuery.data?.pagination.total ?? 0,
    windows: windowsQuery.data ?? [],
    invalidateAll,
    ...eventMutations,
    ...windowMutations,
  };
}

export { EVENTS_PAGE_SIZE };
