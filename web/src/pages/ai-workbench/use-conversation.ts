/**
 * 会话与运行数据查询编排（批次 4，02-ui §5.1）：三组首屏数据并行、各态独立
 * （01 AC-10-4：一处失败不拖住另两处）；查询键统一挂在 ai-workbench 名下。
 */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchMessageView, AiWorkbenchRunView } from '@/lib/contracts/generated';

export const WORKBENCH_KEY_ROOT = 'ai-workbench';

export interface ConversationBundle {
  /** 重取会话详情/运行/提案（对话读取失败重试与终态收敛用）。 */
  reload(): void;
  messages: AiWorkbenchMessageView[];
  conversation: { id: number; title: string } | null;
  messagesFailed: boolean;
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
    updatedAt: number;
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
    updatedAt: row.updatedAt ?? 0,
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
    runs: [...(runsQuery.data?.data ?? [])].sort((a, b) => a.createdAt - b.createdAt),
    runsFailed: runsQuery.isError,
    proposals: (proposalsQuery.data?.data ?? []).map((row) => toProposalRow(row)),
    proposalsFailed: proposalsQuery.isError,
    isLoading: detailQuery.isLoading || runsQuery.isLoading,
    reload,
  };
}

/** 历史抽屉的会话列表（打开时取，游标分页 20 条）。 */
export function useConversationHistoryPage(cursor: number | null) {
  return useQuery({
    queryKey: [WORKBENCH_KEY_ROOT, 'history', cursor],
    queryFn: () => aiWorkbenchApi.conversationList({ limit: 20, cursor: cursor ?? undefined }),
    retry: false,
  });
}
