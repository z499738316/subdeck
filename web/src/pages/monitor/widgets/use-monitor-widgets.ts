/**
 * 监控页看板独立查询（Phase 4 批 6，02-ui §3.5 / §4.5）：
 * - 端点 19 独立查询键、请求不带 query、不设 refetchInterval（不复用右栏 60s 轮询 hook）；
 * - 客户端过滤 type==='widget' ∧ enabled，按 id 升序取前 6；403 静默；
 * - 每个启用组件独立查询详情（取 definition / 标题）与读数（端点 21，由 OutputReadings 发起）。
 */
import { useQuery } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchOutputDetail, AiWorkbenchOutputListItem } from '@/lib/contracts/generated';

export const MONITOR_WIDGETS_KEY = ['monitor', 'widgets', 'outputs'] as const;
export const MONITOR_WIDGET_LIMIT = 6;

export interface MonitorWidgetListState {
  widgets: AiWorkbenchOutputListItem[];
  moreCount: number;
  isLoading: boolean;
  isError: boolean;
  refetch(): void;
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

export function useMonitorWidgets(active: boolean): MonitorWidgetListState {
  const query = useQuery({
    queryKey: MONITOR_WIDGETS_KEY,
    enabled: active,
    queryFn: ({ signal }) => aiWorkbenchApi.outputList({ signal }),
    retry: false,
  });
  const forbidden = query.isError && errorStatus(query.error) === 403;
  const enabledWidgets = (query.data?.data ?? [])
    .filter((item) => item.type === 'widget' && item.enabled === true)
    .sort((left, right) => left.id - right.id);
  return {
    widgets: enabledWidgets.slice(0, MONITOR_WIDGET_LIMIT),
    moreCount: Math.max(0, enabledWidgets.length - MONITOR_WIDGET_LIMIT),
    isLoading: active && query.isLoading,
    isError: active && query.isError && !forbidden,
    refetch: () => {
      void query.refetch();
    },
  };
}

export function useMonitorWidgetDetail(
  widgetId: number,
  active: boolean,
): {
  detail: AiWorkbenchOutputDetail | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch(): void;
} {
  const query = useQuery({
    queryKey: ['monitor', 'widgets', 'detail', widgetId],
    enabled: active,
    queryFn: ({ signal }) => aiWorkbenchApi.outputGet(widgetId, { signal }),
    retry: false,
  });
  return {
    detail: query.data?.data,
    isLoading: active && query.isLoading,
    isError: active && query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}
