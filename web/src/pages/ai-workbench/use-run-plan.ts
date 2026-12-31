/**
 * 计划视图懒查询与整体确认/取消剩余/重试（Phase 4 批 6，02-ui §3.1 / §5.1）：
 * - 按运行独立查询键；补齐运行非进行中才启用；404 = 无计划（缓存 null 不重复请求）；
 * - 整体确认 mutation retry:false、独立 180s 超时、confirm 只由弹窗确认按钮产生；
 * - 并发冲突 / 超时重取视图不重发；取消剩余逐张 cancel(pending)/reject(awaiting)。
 */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { ApiError } from '@/lib/errors';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchPlanResponse, AiWorkbenchRunView } from '@/lib/contracts/generated';
import {
  pendingPlanSteps,
  planCompletedAnnouncement,
  planStartAnnouncement,
  planStoppedAnnouncement,
  remainingSteps,
  type PlanView,
} from './plan-model';
import type { ProposalView } from './workbench-model';
import type { ProposalActionError } from './use-proposal-actions';

type ProposalRow = { id: number } & Record<string, unknown>;
type SubmitFn = (
  kind: 'approve' | 'reject' | 'cancel',
  proposal: ProposalView,
  confirm: true | undefined,
) => Promise<unknown>;

export interface RunPlanApi {
  view: PlanView | null;
  isLoading: boolean;
  isError: boolean;
  refetch(): void;
  approving: boolean;
  approveError: string | null;
  timeoutNotice: boolean;
  approveAll(): Promise<void>;
  canceling: boolean;
  cancelError: string | null;
  cancelRemaining(): Promise<void>;
  retryingId: number | null;
  retryStep(stepNo: number, confirm?: true): Promise<'ok' | 'needs_confirm' | 'failed' | 'skipped'>;
  clearErrors(): void;
}

export function planQueryKey(runId: number): readonly unknown[] {
  return ['ai-workbench', 'run-plan', runId];
}

/** 404（plan_not_found / not_found）视为无计划；其它错误抛出进入读取失败态。 */
async function fetchPlan(id: number, signal?: AbortSignal): Promise<PlanView | null> {
  try {
    const response = await aiWorkbenchApi.runPlanGet(id, { signal });
    return response.data;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

function topProposal(row: ProposalRow): ProposalView {
  return row as unknown as ProposalView;
}

function stopStepNoOf(view: PlanView): number | null {
  const failed = view.steps.find((step) => step.status === 'failed');
  return failed ? failed.stepNo : null;
}

function usePlanQuery(ready: boolean, runId: number): UseQueryResult<PlanView | null, Error> {
  return useQuery({
    queryKey: planQueryKey(runId),
    enabled: ready,
    queryFn: ({ signal }) => fetchPlan(runId, signal),
    retry: false,
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** 事件流 proposal.created 新增步骤提案时（已加载计划）失效一次。 */
function usePlanNewProposalEffect(
  proposals: ProposalRow[],
  ready: boolean,
  key: readonly unknown[],
  queryClient: QueryClient,
): void {
  const idsRef = React.useRef<Set<number>>(new Set());
  React.useEffect(() => {
    const ids = proposals.map((item) => item.id);
    const previous = idsRef.current;
    idsRef.current = new Set(ids);
    if (previous.size === 0 || !ready) return;
    if (ids.some((id) => !previous.has(id)) && queryClient.getQueryData(key) != null) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }, [proposals, ready, key, queryClient]);
}

interface ApproveDeps {
  runId: number;
  key: readonly unknown[];
  announce(text: string, urgent?: boolean): void;
  refreshAfterPlan(): void;
  setApproveError(value: string | null): void;
  setTimeoutNotice(value: boolean): void;
}

function usePlanApproveMutation(
  deps: ApproveDeps,
): UseMutationResult<AiWorkbenchPlanResponse, ApiError, void> {
  const { runId, key, announce, refreshAfterPlan, setApproveError, setTimeoutNotice } = deps;
  const queryClient = useQueryClient();
  return useMutation({
    // 整体确认是同步长请求（最长 160s）：任何失败不自动重试/不补确认。
    retry: false,
    mutationFn: () => aiWorkbenchApi.runPlanApprove(runId, { confirm: true }),
    onSuccess: ({ data }) => {
      queryClient.setQueryData(key, data);
      refreshAfterPlan();
      if (data.status === 'completed') {
        announce(planCompletedAnnouncement(data.stepCount), false);
      } else if (data.status === 'stopped') {
        const stepNo = stopStepNoOf(data);
        if (stepNo !== null) announce(planStoppedAnnouncement(stepNo), true);
      }
    },
    onError: (error) => {
      setApproveError(null);
      if (error.status === 0 && error.code === 'timeout') {
        setTimeoutNotice(true);
        refreshAfterPlan();
        return;
      }
      setApproveError(error.message === '' ? '操作没有完成，稍后再试' : error.message);
      if (error.status === 409 && error.code === 'proposal_revision_conflict') {
        announce('提案刚被处理过，正在刷新', true);
      }
      refreshAfterPlan();
    },
  });
}

function useApproveAll(
  viewRef: React.RefObject<PlanView | null>,
  mutation: UseMutationResult<AiWorkbenchPlanResponse, ApiError, void>,
  runId: number,
  announce: (text: string, urgent?: boolean) => void,
  setApproveError: (value: string | null) => void,
  setTimeoutNotice: (value: boolean) => void,
): () => Promise<void> {
  return React.useCallback(async () => {
    const current = viewRef.current;
    if (!current || mutation.isPending || runId === 0) return;
    setApproveError(null);
    setTimeoutNotice(false);
    announce(planStartAnnouncement(remainingSteps(current)), false);
    try {
      await mutation.mutateAsync();
    } catch {
      // onError 已分类处理；不自动重发、不自动补确认。
    }
  }, [announce, mutation, runId, setApproveError, setTimeoutNotice, viewRef]);
}

function useCancelRemaining(args: {
  viewRef: React.RefObject<PlanView | null>;
  proposals: ProposalRow[];
  actions: { submit: SubmitFn };
  refreshAfterPlan(): void;
  approving: boolean;
}): {
  canceling: boolean;
  cancelError: string | null;
  cancelRemaining(): Promise<void>;
} {
  const { viewRef, proposals, actions, refreshAfterPlan, approving } = args;
  const [canceling, setCanceling] = React.useState(false);
  const [cancelError, setCancelError] = React.useState<string | null>(null);
  const cancelRef = React.useRef(false);
  const cancelRemaining = React.useCallback(async () => {
    const current = viewRef.current;
    if (!current || cancelRef.current || approving) return;
    cancelRef.current = true;
    setCanceling(true);
    setCancelError(null);
    try {
      for (const step of pendingPlanSteps(current)) {
        const row = proposals.find((item) => item.id === step.proposalId);
        if (!row) {
          setCancelError('提案不存在，稍后刷新再试');
          break;
        }
        const proposal = topProposal(row);
        const kind = proposal.status === 'pending' ? 'cancel' : 'reject';
        try {
          await actions.submit(kind, proposal, undefined);
        } catch (error) {
          const typed = error as ProposalActionError | undefined;
          setCancelError(typed && typed.message !== '' ? typed.message : '操作没有完成，稍后再试');
          break;
        }
      }
    } finally {
      cancelRef.current = false;
      setCanceling(false);
      refreshAfterPlan();
    }
  }, [actions, approving, proposals, refreshAfterPlan, viewRef]);
  return { canceling, cancelError, cancelRemaining };
}

function useRetryStep(args: {
  viewRef: React.RefObject<PlanView | null>;
  proposals: ProposalRow[];
  actions: { submit: SubmitFn };
  refreshAfterPlan(): void;
  approving: boolean;
  setTimeoutNotice(value: boolean): void;
  setApproveError(value: string | null): void;
}): {
  retryingId: number | null;
  retryStep(stepNo: number, confirm?: true): Promise<'ok' | 'needs_confirm' | 'failed' | 'skipped'>;
} {
  const { viewRef, proposals, actions, refreshAfterPlan, approving } = args;
  const { setTimeoutNotice, setApproveError } = args;
  const [retryingId, setRetryingId] = React.useState<number | null>(null);
  const retryRef = React.useRef(false);
  const retryStep = React.useCallback(
    async (
      stepNo: number,
      confirm?: true,
    ): Promise<'ok' | 'needs_confirm' | 'failed' | 'skipped'> => {
      const current = viewRef.current;
      if (!current || retryRef.current || approving) return 'skipped';
      const step = current.steps.find((item) => item.stepNo === stepNo);
      const row = step ? proposals.find((item) => item.id === step.proposalId) : undefined;
      if (!row) return 'skipped';
      retryRef.current = true;
      setRetryingId(row.id);
      setApproveError(null);
      setTimeoutNotice(false);
      try {
        await actions.submit('approve', topProposal(row), confirm);
        return 'ok';
      } catch (error) {
        const typed = error as ProposalActionError | undefined;
        if (typed?.needsConfirm) return 'needs_confirm';
        if (typed?.timedOut) {
          setTimeoutNotice(true);
          return 'failed';
        }
        setApproveError(typed && typed.message !== '' ? typed.message : '操作没有完成，稍后再试');
        return 'failed';
      } finally {
        retryRef.current = false;
        setRetryingId(null);
        refreshAfterPlan();
      }
    },
    [actions, approving, proposals, refreshAfterPlan, setApproveError, setTimeoutNotice, viewRef],
  );
  return { retryingId, retryStep };
}

interface RunPlanActionDeps {
  viewRef: React.RefObject<PlanView | null>;
  runId: number;
  key: readonly unknown[];
  proposals: ProposalRow[];
  actions: { submit: SubmitFn };
  announce(text: string, urgent?: boolean): void;
  refreshAfterPlan(): void;
  setApproveError(value: string | null): void;
  setTimeoutNotice(value: boolean): void;
}

function useRunPlanActions(deps: RunPlanActionDeps) {
  const { viewRef, runId, key, proposals, actions, announce, refreshAfterPlan } = deps;
  const { setApproveError, setTimeoutNotice } = deps;
  const mutation = usePlanApproveMutation({
    runId,
    key,
    announce,
    refreshAfterPlan,
    setApproveError,
    setTimeoutNotice,
  });
  const approveAll = useApproveAll(
    viewRef,
    mutation,
    runId,
    announce,
    setApproveError,
    setTimeoutNotice,
  );
  const cancel = useCancelRemaining({
    viewRef,
    proposals,
    actions,
    refreshAfterPlan,
    approving: mutation.isPending,
  });
  const retry = useRetryStep({
    viewRef,
    proposals,
    actions,
    refreshAfterPlan,
    approving: mutation.isPending,
    setTimeoutNotice,
    setApproveError,
  });
  return { mutation, approveAll, cancel, retry };
}

export function useRunPlan(args: {
  run: AiWorkbenchRunView | null;
  proposals: ProposalRow[];
  actions: { submit: SubmitFn };
  announce(text: string, urgent?: boolean): void;
}): RunPlanApi {
  const { run, proposals, actions, announce } = args;
  const queryClient = useQueryClient();
  const ready = run !== null && run.status !== 'running';
  const runId = run?.id ?? 0;
  const key = planQueryKey(runId);
  const query = usePlanQuery(ready, runId);
  const view = query.data ?? null;
  const viewRef = React.useRef<PlanView | null>(null);
  viewRef.current = view;
  const [approveError, setApproveError] = React.useState<string | null>(null);
  const [timeoutNotice, setTimeoutNotice] = React.useState(false);
  const refreshAfterPlan = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: key });
    void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'proposals'] });
    void queryClient.invalidateQueries({ queryKey: ['ai-workbench', 'pending-count'] });
  }, [key, queryClient]);
  const refetch = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: key });
  }, [key, queryClient]);
  usePlanNewProposalEffect(proposals, ready, key, queryClient);
  const { mutation, approveAll, cancel, retry } = useRunPlanActions({
    viewRef,
    runId,
    key,
    proposals,
    actions,
    announce,
    refreshAfterPlan,
    setApproveError,
    setTimeoutNotice,
  });
  const clearErrors = React.useCallback(() => {
    setApproveError(null);
    setTimeoutNotice(false);
  }, []);
  return {
    view,
    isLoading: ready && query.isLoading,
    isError: ready && query.isError,
    refetch,
    approving: mutation.isPending,
    approveError,
    timeoutNotice,
    approveAll,
    canceling: cancel.canceling,
    cancelError: cancel.cancelError,
    cancelRemaining: cancel.cancelRemaining,
    retryingId: retry.retryingId,
    retryStep: retry.retryStep,
    clearErrors,
  };
}
