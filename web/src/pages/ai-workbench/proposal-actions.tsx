/**
 * 提案按钮矩阵与二次确认弹窗（批次 4，02-ui §6.7 + T18-01/02）：
 * 确认值只由弹窗确认按钮的点击产生，保存在本次提交的闭包局部变量里、用后即弃；
 * 任何失败重试都不自动补确认；提交中用不可点状态而非原生禁用（焦点不丢）。
 * 按钮区/确认弹窗/提示行拆分在 proposal-buttons.tsx / proposal-confirm-dialog.tsx /
 * proposal-feedback.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import type { FailureCopy, ProposalView, ResultTarget } from './workbench-model';
import { primaryActionLabel, failureCopy, primaryStyle, resultTarget } from './workbench-model';
import { isAdoptDraft } from './proposal-adopt-model';
import type { ProposalActionError } from './use-proposal-actions';
import type { useProposalActions } from './use-proposal-actions';
import { ProposalPrimaryButtons, ProposalSecondaryButtons } from './proposal-buttons';
import { ProposalConfirmDialog } from './proposal-confirm-dialog';
import { ProposalFeedbackMessages } from './proposal-feedback';

export interface ProposalActionsProps {
  proposal: ProposalView;
  actions: ReturnType<typeof useProposalActions>;
  onPrefill(prefix: string, reference: { type: string; id: string; label: string } | null): void;
  /** 内容区展开状态与切换（待审批默认收起，02-ui §6.7）。 */
  contentOpen?: boolean;
  onToggleContent?: () => void;
  /** 终态后焦点移到状态标签（由卡片侧给 ref）。 */
  statusLabelRef?: React.RefObject<HTMLElement | null>;
  /** 同页「查看结果」回调（S3：replace 写目标键并保留 conversation）；缺省回退站内导航。 */
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
  /** 计划内步骤：受阻原因（主按钮不可点，原因行常显由计划卡提供 id）。 */
  blocked?: 'step_blocked' | 'plan_stopped';
  /** 计划内步骤：执行中 / 整体确认在途，全部按钮不可点。 */
  locked?: boolean;
  blockedNoteId?: string;
}

interface ActionErrorDeps {
  proposal: ProposalView;
  /** 版本号冲突时刷新卡片。 */
  refetch(id: number): void;
  /** 缺确认字段：携带 id+版本号重开弹窗（不自动补确认重发，T18-01）。 */
  armConfirm(): void;
  openConfirm(): void;
  showFeedback(text: string): void;
}

/** 提交失败分类处理：冲突刷新 / 缺确认重弹 / 超时提示 / 通用提示。 */
function handleActionError(error: ProposalActionError | unknown, deps: ActionErrorDeps): void {
  const typed = error as ProposalActionError;
  if (typed === undefined || typed === null) return;
  if (typed.conflict) {
    deps.refetch(deps.proposal.id);
    return;
  }
  if (typed.needsConfirm) {
    // 缺确认字段：重新弹窗；**不自动补确认重发**（T18-01）。
    deps.armConfirm();
    deps.openConfirm();
    return;
  }
  if (typed.timedOut) {
    deps.showFeedback('仍在执行，稍后刷新查看结果');
    return;
  }
  deps.showFeedback(typed.message === '' ? '操作没有完成，稍后再试' : typed.message);
}

/** 提交与二次确认状态（确认值只由弹窗确认按钮闭包产生，绑定 id+版本号，用后即弃）。 */
function useProposalSubmit(
  proposal: ProposalView,
  actions: ReturnType<typeof useProposalActions>,
  statusLabelRef?: React.RefObject<HTMLElement | null>,
): {
  confirmOpen: boolean;
  setConfirmOpen(open: boolean): void;
  feedback: string | null;
  setFeedback(text: string | null): void;
  confirmTextRef: React.RefObject<{ id: number; revision: number } | null>;
  doSubmit(kind: 'approve' | 'reject' | 'cancel', confirm: true | undefined): void;
  onPrimary(): void;
} {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const confirmTextRef = React.useRef<{ id: number; revision: number } | null>(null);
  /** 提交：confirm 参数只来自弹窗确认按钮闭包，不读地址/存储/页面状态。 */
  const doSubmit = React.useCallback(
    (kind: 'approve' | 'reject' | 'cancel', confirm: true | undefined) => {
      setFeedback(null);
      actions
        .submit(kind, proposal, confirm)
        .then(() => {
          // 终态后主按钮消失：焦点移到状态标签并播报（02-ui §6.7）。
          statusLabelRef?.current?.focus();
        })
        .catch((error: ProposalActionError | unknown) => {
          handleActionError(error, {
            proposal,
            refetch: actions.refetch,
            armConfirm: () => {
              confirmTextRef.current = { id: proposal.id, revision: proposal.proposalRevision };
            },
            openConfirm: () => setConfirmOpen(true),
            showFeedback: setFeedback,
          });
        });
    },
    [actions, proposal, statusLabelRef],
  );
  const onPrimary = React.useCallback(() => {
    if (proposal.requiresConfirm) {
      confirmTextRef.current = { id: proposal.id, revision: proposal.proposalRevision };
      setConfirmOpen(true);
      return;
    }
    doSubmit('approve', undefined);
  }, [doSubmit, proposal]);
  return {
    confirmOpen,
    setConfirmOpen,
    feedback,
    setFeedback,
    confirmTextRef,
    doSubmit,
    onPrimary,
  };
}

function useResultOpener(
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void,
): (target: ResultTarget) => void {
  return React.useCallback(
    (target: ResultTarget) => {
      if (target.kind === 'route') {
        window.location.assign(target.route);
        return;
      }
      if (onOpenResult) {
        onOpenResult(target.key, target.id);
        return;
      }
      const query = target.id === null ? '' : `?${target.key}=${target.id}`;
      window.location.assign(`#/ai${query}`);
    },
    [onOpenResult],
  );
}

const STRICT_NUMERIC_ID = /^[1-9][0-9]{0,11}$/;

function useDraftOpener(
  proposal: ProposalView,
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void,
): (() => void) | undefined {
  return React.useMemo(() => {
    if (!isAdoptDraft(proposal) || !onOpenResult) return undefined;
    const raw = proposal.targetId;
    if (typeof raw !== 'string' || !STRICT_NUMERIC_ID.test(raw)) return undefined;
    const id = Number(raw);
    return () => onOpenResult('output', id, 'draft');
  }, [onOpenResult, proposal]);
}

function ProposalDecisionDialog({
  proposal,
  primaryLabel,
  style,
  submit,
  primaryRef,
}: {
  proposal: ProposalView;
  primaryLabel: string;
  style: ReturnType<typeof primaryStyle>;
  submit: ReturnType<typeof useProposalSubmit>;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
}): React.ReactElement {
  return (
    <ProposalConfirmDialog
      open={submit.confirmOpen}
      onOpenChange={submit.setConfirmOpen}
      proposal={proposal}
      primaryLabel={primaryLabel}
      style={style}
      confirmRef={submit.confirmTextRef}
      onConfirm={() => submit.doSubmit('approve', true)}
      returnFocusRef={primaryRef}
    />
  );
}

function completedResultTarget(proposal: ProposalView): ResultTarget | null {
  if (proposal.status !== 'completed') return null;
  return resultTarget(proposal.targetType, proposal.targetId ?? null);
}

function useProposalActionState(
  proposal: ProposalView,
  actions: ReturnType<typeof useProposalActions>,
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void,
): {
  inFlight: boolean;
  editable: boolean;
  primaryLabel: string;
  style: ReturnType<typeof primaryStyle>;
  failure: FailureCopy | null;
  result: ResultTarget | null;
  openResult: (target: ResultTarget) => void;
  onViewDraft: (() => void) | undefined;
} {
  return {
    inFlight: actions.pendingId === proposal.id,
    editable: proposal.status === 'pending' || proposal.status === 'awaiting_approval',
    primaryLabel: primaryActionLabel(proposal),
    style: primaryStyle(proposal),
    failure: proposal.status === 'failed' ? failureCopy(proposal) : null,
    result: completedResultTarget(proposal),
    openResult: useResultOpener(onOpenResult),
    onViewDraft: useDraftOpener(proposal, onOpenResult),
  };
}

export function ProposalActions({
  proposal,
  actions,
  onPrefill,
  contentOpen,
  onToggleContent,
  statusLabelRef,
  onOpenResult,
  blocked,
  locked = false,
  blockedNoteId,
}: ProposalActionsProps): React.ReactElement {
  const submit = useProposalSubmit(proposal, actions, statusLabelRef);
  const primaryRef = React.useRef<HTMLButtonElement | null>(null);
  const state = useProposalActionState(proposal, actions, onOpenResult);
  return (
    <div className="mt-2" data-testid="proposal-actions">
      <div className="flex flex-wrap items-center gap-2">
        <ProposalSecondaryButtons
          proposal={proposal}
          inFlight={state.inFlight}
          failure={state.failure}
          result={state.result}
          onOpenResult={state.openResult}
          onSubmit={(kind) => submit.doSubmit(kind, undefined)}
          onPrefill={onPrefill}
          onShowFeedback={submit.setFeedback}
          contentOpen={contentOpen}
          onToggleContent={onToggleContent}
          locked={locked}
          onViewDraft={state.onViewDraft}
        />
        <ProposalPrimaryButtons
          editable={state.editable}
          inFlight={state.inFlight}
          style={state.style}
          primaryLabel={state.primaryLabel}
          status={proposal.status}
          onPrimary={submit.onPrimary}
          primaryRef={primaryRef}
          blocked={blocked}
          locked={locked}
          blockedNoteId={blockedNoteId}
        />
      </div>
      <ProposalFeedbackMessages
        proposal={proposal}
        feedback={submit.feedback}
        failure={state.failure}
      />
      <ProposalDecisionDialog
        proposal={proposal}
        primaryLabel={state.primaryLabel}
        style={state.style}
        submit={submit}
        primaryRef={primaryRef}
      />
    </div>
  );
}
