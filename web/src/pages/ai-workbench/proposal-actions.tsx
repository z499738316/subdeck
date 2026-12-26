/**
 * 提案按钮矩阵与二次确认弹窗（批次 4，02-ui §6.7 + T18-01/02）：
 * 确认值只由弹窗确认按钮的点击产生，保存在本次提交的闭包局部变量里、用后即弃；
 * 任何失败重试都不自动补确认；提交中用不可点状态而非原生禁用（焦点不丢）。
 * 按钮区/确认弹窗/提示行拆分在 proposal-buttons.tsx / proposal-confirm-dialog.tsx /
 * proposal-feedback.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import type { FailureCopy, ProposalView } from './workbench-model';
import { primaryActionLabel, failureCopy, primaryStyle, targetRoute } from './workbench-model';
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

export function ProposalActions({
  proposal,
  actions,
  onPrefill,
  contentOpen,
  onToggleContent,
  statusLabelRef,
}: ProposalActionsProps): React.ReactElement {
  const inFlight = actions.pendingId === proposal.id;
  const editable = proposal.status === 'pending' || proposal.status === 'awaiting_approval';
  const primaryLabel = primaryActionLabel(proposal);
  const style = primaryStyle(proposal);
  const submit = useProposalSubmit(proposal, actions, statusLabelRef);
  const failure: FailureCopy | null = proposal.status === 'failed' ? failureCopy(proposal) : null;
  const resultRoute =
    proposal.status === 'completed'
      ? targetRoute(proposal.targetType, proposal.targetId ?? null)
      : null;
  return (
    <div className="mt-2" data-testid="proposal-actions">
      <div className="flex flex-wrap items-center gap-2">
        <ProposalSecondaryButtons
          proposal={proposal}
          inFlight={inFlight}
          failure={failure}
          resultRoute={resultRoute}
          onSubmit={(kind) => submit.doSubmit(kind, undefined)}
          onPrefill={onPrefill}
          onShowFeedback={submit.setFeedback}
          contentOpen={contentOpen}
          onToggleContent={onToggleContent}
        />
        <ProposalPrimaryButtons
          editable={editable}
          inFlight={inFlight}
          style={style}
          primaryLabel={primaryLabel}
          status={proposal.status}
          onPrimary={submit.onPrimary}
        />
      </div>
      <ProposalFeedbackMessages proposal={proposal} feedback={submit.feedback} failure={failure} />

      {/* 二次确认弹窗（警告框）：取消为初始焦点；确认值用后即弃 */}
      <ProposalConfirmDialog
        open={submit.confirmOpen}
        onOpenChange={submit.setConfirmOpen}
        proposal={proposal}
        primaryLabel={primaryLabel}
        style={style}
        confirmRef={submit.confirmTextRef}
        onConfirm={() => submit.doSubmit('approve', true)}
      />
    </div>
  );
}
