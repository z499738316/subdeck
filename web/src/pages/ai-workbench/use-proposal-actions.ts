/**
 * 审批提交 hook（批次 4，T18-01/03/04/06）：批准、拒绝、取消收拢在同一个闸门。
 * 红线：确认值只由弹窗确认按钮产生、保存在本次提交的闭包局部变量里、绑定提案 id
 * 与版本号、用后即弃；任何失败重试都不得自动补确认；在途标志拦住重复提交；
 * 一律走不重试的 mutation；403 不整页替换，只在卡片内提示。
 */
import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/errors';
import { aiWorkbenchApi, PROPOSAL_APPROVE_TIMEOUT_MS } from '@/lib/api/ai-workbench';
import type { AiWorkbenchProposalResponse } from '@/lib/contracts/generated';
import type { ProposalView } from './workbench-model';

export type ProposalActionKind = 'approve' | 'reject' | 'cancel';

export interface ProposalActionError {
  message: string;
  /** 版本号冲突：调用方刷新卡片。 */
  conflict: boolean;
  /** 缺少确认字段：调用方重新弹窗。 */
  needsConfirm: boolean;
  /** 超时：仍在执行，给手动刷新入口，不自动轮询不重发（T18-05）。 */
  timedOut: boolean;
}

export interface ProposalActionResult {
  proposal: ProposalView;
}

export interface ProposalActionsApi {
  /** 提交在途（同一提案同时只允许一个在途请求）。 */
  pendingId: number | null;
  submit(
    kind: ProposalActionKind,
    proposal: ProposalView,
    /** 确认值：只由弹窗确认按钮点击产生，闭包局部变量传入，用后即弃。 */
    confirm: true | undefined,
  ): Promise<ProposalActionResult>;
  /** 前端超时后的重取（不重发提交）。 */
  refetch(id: number): Promise<ProposalView | null>;
}

/** ApiError → ProposalActionError 分类抛出（409 冲突 / 422 缺确认 / 0 超时 / 通用）。 */
function throwActionError(
  error: ApiError,
  onAnnounce: (text: string, urgent: boolean) => void,
): never {
  if (error.status === 409) {
    // 版本号冲突（含重复点击）：只有第一次生效，随后刷新。
    onAnnounce('提案刚被处理过，正在刷新', true);
    throw {
      message: error.message,
      conflict: true,
      needsConfirm: false,
      timedOut: false,
    } satisfies ProposalActionError;
  }
  if (error.status === 422 && error.code === 'explicit_confirmation_required') {
    throw {
      message: '需要确认后才能执行',
      conflict: false,
      needsConfirm: true,
      timedOut: false,
    } satisfies ProposalActionError;
  }
  if (error.status === 0 && error.code === 'timeout') {
    throw {
      message: error.message,
      conflict: false,
      needsConfirm: false,
      timedOut: true,
    } satisfies ProposalActionError;
  }
  throw {
    message: error.message,
    conflict: false,
    needsConfirm: false,
    timedOut: false,
  } satisfies ProposalActionError;
}

/** 提交落地后：就地更新卡片缓存（T18-03：以响应为准）并失效列表/计数查询。 */
function refreshAfterAction(
  queryClient: QueryClient,
  response: AiWorkbenchProposalResponse | undefined,
): void {
  const proposal = response?.data;
  const id = typeof proposal === 'object' && proposal !== null ? proposal.id : undefined;
  if (typeof id === 'number') {
    queryClient.setQueryData(['ai-workbench', 'proposal', id], { data: proposal });
  }
  queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'proposals'] });
  queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'pending-count'] });
  // Phase 4 批 6：提案操作成功后失效已加载的计划视图（无计划缓存 null 不重取）。
  queryClient.invalidateQueries({
    queryKey: ['ai-workbench', 'run-plan'],
    predicate: (query) => query.state.data !== null && query.state.data !== undefined,
  });
  // Phase 3 批 3（02-ui §4.1 / §3.1）：提案操作成功后刷新产出段与触发器段查询。
  queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'outputs'] });
  queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'triggers'] });
}

/** 提交结果播报（按动作与终态）。 */
function announceOutcome(
  onAnnounce: (text: string, urgent: boolean) => void,
  kind: ProposalActionKind,
  data: AiWorkbenchProposalResponse['data'],
): void {
  const labels: Record<ProposalActionKind, string> = {
    approve:
      data.status === 'completed' ? `提案 ${data.number} 执行完成` : `提案 ${data.number} 执行失败`,
    reject: `提案 ${data.number} 拒绝`,
    cancel: `提案 ${data.number} 取消`,
  };
  onAnnounce(labels[kind], data.status === 'failed');
}

export function useProposalActions(
  onAnnounce: (text: string, urgent: boolean) => void,
): ProposalActionsApi {
  const queryClient = useQueryClient();
  const [pendingId, setPendingId] = React.useState<number | null>(null);
  const pendingIdRef = React.useRef<number | null>(null);

  const mutation = useMutation<
    AiWorkbenchProposalResponse,
    ApiError,
    { kind: ProposalActionKind; proposal: ProposalView; confirm: true | undefined }
  >({
    // 审批是同步执行的非幂等写：任何情况下不自动重试（T18-04）。
    retry: false,
    mutationFn: async ({ kind, proposal, confirm }) => {
      const revision = proposal.proposalRevision;
      if (kind === 'approve')
        return aiWorkbenchApi.proposalApprove(proposal.id, { proposalRevision: revision, confirm });
      if (kind === 'reject')
        return aiWorkbenchApi.proposalReject(proposal.id, { proposalRevision: revision });
      return aiWorkbenchApi.proposalCancel(proposal.id, { proposalRevision: revision });
    },
    onMutate: ({ proposal }) => {
      pendingIdRef.current = proposal.id;
      setPendingId(proposal.id);
    },
    onSettled: (response) => {
      pendingIdRef.current = null;
      setPendingId(null);
      refreshAfterAction(queryClient, response);
    },
    onSuccess: ({ data }, { kind }) => {
      announceOutcome(onAnnounce, kind, data);
    },
  });

  const submit = React.useCallback<ProposalActionsApi['submit']>(
    (kind, proposal, confirm) => {
      if (pendingIdRef.current !== null) {
        return Promise.reject(new Error('in-flight'));
      }
      return mutation
        .mutateAsync({ kind, proposal, confirm })
        .then(({ data }) => ({ proposal: data }))
        .catch((error: unknown) => {
          if (error instanceof ApiError) throwActionError(error, onAnnounce);
          throw error;
        });
    },
    [mutation, onAnnounce],
  );

  const refetch = React.useCallback<ProposalActionsApi['refetch']>(async (id) => {
    const response = await aiWorkbenchApi.proposalGet(id);
    return response.data;
  }, []);

  return { pendingId, submit, refetch };
}

export { PROPOSAL_APPROVE_TIMEOUT_MS };
