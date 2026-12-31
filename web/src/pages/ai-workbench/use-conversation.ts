/**
 * 会话与运行数据查询编排（批次 4，02-ui §5.1）：三组首屏数据并行、各态独立
 * （01 AC-10-4：一处失败不拖住另两处）；查询键统一挂在 ai-workbench 名下。
 */
import * as React from 'react';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { ApiError } from '@/lib/errors';
import type {
  AiWorkbenchConversationListResponse,
  AiWorkbenchMessageView,
  AiWorkbenchRunView,
} from '@/lib/contracts/generated';

export const WORKBENCH_KEY_ROOT = 'ai-workbench';

export interface ConversationBundle {
  /** 重取会话详情/运行/提案（对话读取失败重试与终态收敛用）。 */
  reload(): void;
  messages: AiWorkbenchMessageView[];
  conversation: { id: number; title: string } | null;
  messagesFailed: boolean;
  /** 会话详情（消息）读取中：导出按钮禁用原因「对话还没有消息」优先于可用态。 */
  messagesLoading: boolean;
  runs: AiWorkbenchRunView[];
  runsFailed: boolean;
  proposals: Array<{
    id: number;
    runId: number | null;
    conversationId: number | null;
    number: string;
    title: string;
    status: string;
    statusLabel: string;
    risk: string;
    elevated: boolean;
    kind: string;
    requiresConfirm: boolean;
    proposalRevision: number;
    retryable: boolean;
    failureKind: string | null;
    summary: string;
    targetId: string | null;
    targetType: string;
    payload: Record<string, unknown> | null;
    diff: Record<string, unknown> | null;
    decidedBy: string | null;
    origin?: Array<{ tool: string; seq: number; objectTypes?: string[] }>;
    updatedAt: number;
    execResult: {
      ok?: boolean;
      warnings?: string[];
      message?: string | null;
      failureKind?: string | null;
    } | null;
  }>;
  proposalsFailed: boolean;
  isLoading: boolean;
}

/** 行视图 → 页面用提案行（缺省字段补默认值；conversationId 行视图暂无）。 */
function toProposalRow(
  row: Awaited<ReturnType<typeof aiWorkbenchApi.proposalList>>['data'][number],
): ConversationBundle['proposals'][number] {
  return {
    id: row.id,
    runId: row.runId ?? null,
    conversationId: null, // 行视图暂无 conversationId：定位走 runId → run.conversationId（契约补字段后直读）
    number: row.number,
    title: row.title,
    status: row.status,
    statusLabel: row.statusLabel,
    risk: row.risk,
    elevated: row.elevated,
    kind: row.kind,
    // 批次 6（T18-03 登记更正落地）：契约 required，但仍兜底——字段缺失时按「需要确认」处理。
    requiresConfirm: row.requiresConfirm !== false,
    proposalRevision: row.proposalRevision,
    retryable: row.retryable ?? false,
    failureKind: row.failureKind ?? null,
    summary: row.summary,
    targetId: row.targetId ?? null,
    targetType: row.targetType,
    payload: row.payload ?? null,
    diff: row.diff ?? null,
    decidedBy: row.decidedBy ?? null,
    origin: row.origin ?? [],
    updatedAt: row.updatedAt ?? 0,
    execResult: row.execResult ?? null,
  };
}

export function useConversationData(conversationId: number | null): ConversationBundle {
  const queryClient = useQueryClient();
  const detailQuery = useQuery({
    queryKey: [WORKBENCH_KEY_ROOT, 'conversation', conversationId],
    queryFn: () => aiWorkbenchApi.conversationDetail(conversationId as number),
    enabled: conversationId !== null,
    retry: false,
  });
  const runsQuery = useQuery({
    queryKey: [WORKBENCH_KEY_ROOT, 'runs', conversationId],
    queryFn: () => aiWorkbenchApi.runList({ conversationId: conversationId as number, limit: 100 }),
    enabled: conversationId !== null,
    retry: false,
  });
  const proposalsQuery = useQuery({
    queryKey: [WORKBENCH_KEY_ROOT, 'proposals', conversationId],
    queryFn: () =>
      aiWorkbenchApi.proposalList({ conversationId: conversationId as number, limit: 100 }),
    enabled: conversationId !== null,
    retry: false,
  });
  const reload = React.useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: [WORKBENCH_KEY_ROOT, 'conversation', conversationId],
    });
    void queryClient.invalidateQueries({ queryKey: [WORKBENCH_KEY_ROOT, 'runs', conversationId] });
    void queryClient.invalidateQueries({
      queryKey: [WORKBENCH_KEY_ROOT, 'proposals', conversationId],
    });
  }, [conversationId, queryClient]);
  const conversation = detailQuery.data?.data.conversation ?? null;
  return {
    conversation: conversation === null ? null : { id: conversation.id, title: conversation.title },
    messages: detailQuery.data?.data.messages ?? [],
    messagesFailed: detailQuery.isError,
    messagesLoading: detailQuery.isLoading,
    runs: [...(runsQuery.data?.data ?? [])].sort((a, b) => a.createdAt - b.createdAt),
    runsFailed: runsQuery.isError,
    proposals: (proposalsQuery.data?.data ?? []).map((row) => toProposalRow(row)),
    proposalsFailed: proposalsQuery.isError,
    isLoading: detailQuery.isLoading || runsQuery.isLoading,
    reload,
  };
}

/** 历史列表每页条数。 */
const HISTORY_PAGE_SIZE = 20;

export type HistoryPage = AiWorkbenchConversationListResponse;
export type HistoryInfiniteData = InfiniteData<HistoryPage, number | null>;

export function historyQueryKey(q: string): readonly ['ai-workbench', 'history', string] {
  return [WORKBENCH_KEY_ROOT, 'history', q] as const;
}

/** 历史搜索错误文案分流（02-ui §4.4 / §13 #7）。 */
export function historyErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 422) return error.message || '历史对话读取失败';
    if (error.status === 429) return '搜索太频繁，稍后再试';
  }
  return '历史对话读取失败';
}

/** 关闭抽屉时只保留第一页（重开只重取第一页，避免逐页重取触发限流）。 */
function trimHistoryPagesToFirst(queryClient: QueryClient, q: string): boolean {
  const key = historyQueryKey(q);
  const existing = queryClient.getQueryData<HistoryInfiniteData>(key);
  if (existing === undefined) return false;
  if (existing.pages.length > 1) {
    queryClient.setQueryData<HistoryInfiniteData>(key, {
      pages: existing.pages.slice(0, 1),
      pageParams: existing.pageParams.slice(0, 1),
    });
  }
  return true;
}

/**
 * 历史抽屉会话列表（Phase 4 批 5，02-ui §3.2 / §4.4）：
 * 关键词 q 变化即新查询键（游标重置、从第一页重取）；「加载更早」追加下一页；
 * 关闭抽屉保留关键词、清空已加载更早页，重开只重取第一页。
 */
export function useConversationHistory(q: string, open: boolean) {
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: historyQueryKey(q),
    queryFn: ({ pageParam }) => {
      const params: { limit: number; q?: string; cursor?: number } = { limit: HISTORY_PAGE_SIZE };
      if (q !== '') params.q = q;
      if (pageParam !== null) params.cursor = pageParam;
      return aiWorkbenchApi.conversationList(params);
    },
    initialPageParam: null as number | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    retry: false,
    // 显示缓存只用于首屏；重取一律由关键词变化 / 重开 / 删除失效显式触发（避免多页重复请求）。
    staleTime: Infinity,
  });
  const wasOpenRef = React.useRef(open);
  const previousQRef = React.useRef(q);
  React.useEffect(() => {
    if (previousQRef.current === q) return;
    previousQRef.current = q;
    if (queryClient.getQueryData<HistoryInfiniteData>(historyQueryKey(q)) === undefined) return;
    trimHistoryPagesToFirst(queryClient, q);
    void queryClient.invalidateQueries({ queryKey: historyQueryKey(q), exact: true });
  }, [q, queryClient]);
  React.useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) {
      if (wasOpen) trimHistoryPagesToFirst(queryClient, q);
      return;
    }
    if (wasOpen) return;
    if (queryClient.getQueryData<HistoryInfiniteData>(historyQueryKey(q)) === undefined) return;
    trimHistoryPagesToFirst(queryClient, q);
    void queryClient.invalidateQueries({ queryKey: historyQueryKey(q), exact: true });
  }, [open, q, queryClient]);
  return query;
}

/** 删除对话后使历史列表失效（搜索态与全量态同步；02-ui §3.2 / 01 F-2）。 */
export function useInvalidateConversationHistory(): () => Promise<void> {
  const queryClient = useQueryClient();
  return React.useCallback(
    () => queryClient.invalidateQueries({ queryKey: [WORKBENCH_KEY_ROOT, 'history'] }),
    [queryClient],
  );
}
