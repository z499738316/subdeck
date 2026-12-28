/**
 * 运行视图数据编排（批次 3，02-ui §7.7）：运行详情（进行中 5 秒轮询，终态停）+
 * 按运行取提案 + 停止运行 + 下次触发电文。
 */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchRunDetail } from '@/lib/contracts/generated';
import { nextFireText, type NextFireTriggerLike, type ProposalView } from './workbench-model';
import { triggersKey } from './use-triggers';

// m2 终审修复：运行视图行 = 契约 RunDetail 全量（agent / statusLabel / model /
// createdAt 等真实字段直接透传给运行卡片，不再写死 'auto' / 空名称 / 空状态）。
export type RunDetailShape = AiWorkbenchRunDetail;

function useRunViewQueries(runId: number | null, open: boolean) {
  const detailQuery = useQuery({
    queryKey: ['ai-workbench', 'runs', 'detail', runId],
    enabled: open && runId !== null,
    queryFn: ({ signal }) => aiWorkbenchApi.runDetail(runId as number, { signal }),
    refetchInterval: (query) =>
      String((query.state.data as { data?: { status?: string } } | undefined)?.data?.status) ===
      'running'
        ? 5_000
        : false,
  });
  const proposalsQuery = useQuery({
    queryKey: ['ai-workbench', 'proposals', 'run', runId],
    enabled: open && runId !== null,
    queryFn: ({ signal }) =>
      aiWorkbenchApi.proposalList({ runId: runId as number, limit: 10 }, { signal }),
  });
  return { detailQuery, proposalsQuery };
}

export function useRunViewData(input: {
  runId: number | null;
  open: boolean;
  schedulerEnabled: boolean | null;
  announce(text: string): void;
}): {
  run: RunDetailShape | null;
  proposals: ProposalView[];
  isPending: boolean;
  isError: boolean;
  refetch(): void;
  stopRun(): void;
  nextFire: string | null;
} {
  const { runId, open, schedulerEnabled, announce } = input;
  const queryClient = useQueryClient();
  const { detailQuery, proposalsQuery } = useRunViewQueries(runId, open);
  const run = (detailQuery.data?.data as unknown as RunDetailShape | undefined) ?? null;
  const triggerSource = run?.source === 'trigger';
  const stopRun = React.useCallback(() => {
    if (runId === null) return;
    void aiWorkbenchApi
      .runStop(runId)
      .then(() => {
        announce(`运行 #${runId} 停止`);
        void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'runs', 'detail', runId] });
        void queryClient.invalidateQueries({ queryKey: triggersKey() });
      })
      .catch(() => {
        // 已结束（409）忽略并刷新（02-ui §7.2）。
        void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'runs', 'detail', runId] });
      });
  }, [announce, queryClient, runId]);
  const nextFire = React.useMemo<string | null>(() => {
    if (!triggerSource) return null;
    const trigger: NextFireTriggerLike | null =
      run?.triggerId !== null && run?.triggerId !== undefined
        ? {
            type: run?.triggerType ?? 'cron',
            eventKey: run?.triggerType === 'event' ? (run?.triggerType ?? '') : null,
          }
        : null;
    return nextFireText(trigger, schedulerEnabled === true);
  }, [run?.triggerId, run?.triggerType, schedulerEnabled, triggerSource]);
  return {
    run,
    proposals: proposalsQuery.data?.data ?? [],
    isPending: detailQuery.isPending,
    isError: detailQuery.isError,
    refetch: () => void detailQuery.refetch(),
    stopRun,
    nextFire,
  };
}
