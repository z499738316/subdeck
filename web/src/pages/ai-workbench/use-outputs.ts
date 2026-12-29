/**
 * 产出查询 hooks（Phase 3 批 3，02-ui §3.1）：列表 / 详情 / 看板读数三条查询。
 * 键 ['ai-workbench','outputs']；失败只影响产出段（不拖累触发器段与对话区）。
 * 读数只在抽屉打开且为启用中的看板组件时取一次（聚焦重取由全局默认提供、不定时轮询）。
 */
import { useQuery } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type {
  AiWorkbenchOutputDetail,
  AiWorkbenchOutputListItem,
  AiWorkbenchOutputReadings,
} from '@/lib/contracts/generated';

export type OutputListItem = AiWorkbenchOutputListItem;
export type OutputDetail = AiWorkbenchOutputDetail;
export type OutputReadings = AiWorkbenchOutputReadings;

export function outputsKey(): readonly string[] {
  return ['ai-workbench', 'outputs'];
}

export function useOutputList(): {
  data: OutputListItem[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: outputsKey(),
    queryFn: ({ signal }) => aiWorkbenchApi.outputList({ signal }),
    refetchInterval: 60_000,
  });
  return {
    data: query.data?.data,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}

export function useOutputDetail(id: number | null): {
  data: OutputDetail | undefined;
  isLoading: boolean;
  /** 404 = 产出不存在（深链空视图分支）。 */
  isMissing: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: ['ai-workbench', 'outputs', 'detail', id],
    enabled: id !== null,
    queryFn: ({ signal }) => aiWorkbenchApi.outputGet(id as number, { signal }),
    retry: false,
  });
  const status = (query.error as { status?: number } | null)?.status;
  return {
    data: query.data?.data,
    isLoading: id !== null && query.isLoading,
    isMissing: id !== null && query.isError && status === 404,
    isError: id !== null && query.isError && status !== 404,
    refetch: () => {
      void query.refetch();
    },
  };
}

export function useOutputReadings(
  id: number | null,
  enabled: boolean,
): {
  data: OutputReadings | undefined;
  isLoading: boolean;
  isNotFound: boolean;
  isWrongType: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const active = id !== null && enabled;
  const query = useQuery({
    queryKey: ['ai-workbench', 'outputs', 'readings', id],
    enabled: active,
    queryFn: ({ signal }) => aiWorkbenchApi.outputReadings(id as number, { signal }),
    retry: false,
  });
  const status = (query.error as { status?: number } | null)?.status;
  return {
    data: query.data?.data,
    isLoading: active && query.isLoading,
    isNotFound: active && query.isError && status === 404,
    isWrongType: active && query.isError && status === 422,
    isError: active && query.isError && status !== 404 && status !== 422,
    refetch: () => {
      void query.refetch();
    },
  };
}
