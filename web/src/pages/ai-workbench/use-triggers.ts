/**
 * 触发器查询 hooks（批次 3，02-ui §3.2 use-triggers）：列表 / 单条详情 / 某触发器最近运行 /
 * 运行详情 / 按运行取提案。键 ['ai-workbench','triggers']；失败右栏隔离（不影响对话区）。
 */
import { useQuery } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type {
  AiWorkbenchTriggerDetail,
  AiWorkbenchTriggerListItem,
} from '@/lib/contracts/generated';

export type TriggerListItem = AiWorkbenchTriggerListItem;
export type TriggerDetail = AiWorkbenchTriggerDetail;

export function triggersKey(): readonly string[] {
  return ['ai-workbench', 'triggers'];
}

export function useTriggerList(enabled = true): {
  data: TriggerListItem[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: triggersKey(),
    enabled,
    queryFn: ({ signal }) => aiWorkbenchApi.triggerList({ signal }),
    refetchInterval: 60_000,
  });
  return {
    data: query.data?.data,
    isLoading: query.isPending,
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}

export function useTriggerDetail(id: number | null): {
  data: TriggerDetail | undefined;
  isLoading: boolean;
  /** 404 = 触发器不存在（深链空视图分支）。 */
  isMissing: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: ['ai-workbench', 'triggers', 'detail', id],
    enabled: id !== null,
    queryFn: ({ signal }) => aiWorkbenchApi.triggerGet(id as number, { signal }),
    retry: false,
  });
  const status = (query.error as { status?: number } | null)?.status;
  return {
    data: query.data?.data,
    isLoading: query.isPending,
    isMissing: query.isError && status === 404,
    isError: query.isError && status !== 404,
    refetch: () => {
      void query.refetch();
    },
  };
}

/** 该触发器最近 10 次运行（运行列表按触发器编号筛选，limit=10）。 */
export function useTriggerRecentRuns(triggerId: number | null): {
  runIds: number[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: ['ai-workbench', 'triggers', 'runs', triggerId],
    enabled: triggerId !== null,
    queryFn: ({ signal }) =>
      aiWorkbenchApi.runList({ triggerId: triggerId as number, limit: 10 }, { signal }),
  });
  return {
    runIds: query.data?.data.map((row) => row.id) ?? [],
    isLoading: query.isPending,
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}
