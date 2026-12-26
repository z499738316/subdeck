/**
 * 待审批计数 hook（批次 4，01 §4.2）：进入页面、窗口重新获得焦点、审批操作之后刷新；
 * 页面可见期间每 60 秒轮询兜底；页面隐藏时不轮询；计数只在增加时播报。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';

export const PENDING_POLL_MS = 60_000;
export const PENDING_PAGE_SIZE = 50;

export interface PendingApprovals {
  count: number | null;
  loadFailed: boolean;
  proposals: Array<{
    id: number;
    number: string;
    title: string;
    status: string;
    requiresConfirm: boolean;
    conversationId: number | null;
    runId: number | null;
    createdAt: number;
  }>;
}

export function usePendingApprovals(
  onAnnounce: (text: string) => void,
): PendingApprovals & { refresh(): void } {
  const previousCount = React.useRef<number | null>(null);
  const query = useQuery({
    queryKey: ['ai-workbench', 'pending-count'],
    queryFn: () =>
      aiWorkbenchApi
        .proposalList({ status: 'pending', limit: PENDING_PAGE_SIZE })
        .then(async (pending) => {
          const awaiting = await aiWorkbenchApi.proposalList({
            status: 'awaiting_approval',
            limit: PENDING_PAGE_SIZE,
          });
          const rows = [...pending.data, ...awaiting.data].map((row) => ({
            id: row.id,
            number: row.number,
            title: row.title,
            status: row.status,
            // 批次 6（T18-03 登记更正落地）：契约 required，但仍兜底——字段缺失时按「需要确认」处理。
            requiresConfirm: row.requiresConfirm !== false,
            conversationId:
              (row as unknown as { conversationId?: number | null }).conversationId ?? null,
            runId: row.runId ?? null,
            createdAt: row.updatedAt ?? 0,
          }));
          return rows;
        }),
    refetchInterval: PENDING_POLL_MS,
    // 页面隐藏时不轮询；窗口聚焦由全局 refetchOnWindowFocus 兜底 + 下方显式刷新。
    refetchIntervalInBackground: false,
    retry: false,
  });
  const count = query.isSuccess ? query.data.length : null;
  React.useEffect(() => {
    if (count !== null && previousCount.current !== null && count > previousCount.current) {
      onAnnounce(`待审批 ${count} 项`);
    }
    if (count !== null) previousCount.current = count;
  }, [count, onAnnounce]);
  return {
    count,
    loadFailed: query.isError,
    proposals: query.data ?? [],
    refresh() {
      void query.refetch();
    },
  };
}
