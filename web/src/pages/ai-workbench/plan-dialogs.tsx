/**
 * 计划确认弹窗组（Phase 4 批 6，02-ui §3.1 / §3.2）：整体确认弹窗 + 可重试停点
 * 缺确认时沿用的提案确认弹窗。确认值绑定运行编号 / 提案 id+版本号，用后即弃。
 */
import * as React from 'react';
import { ProposalConfirmDialog } from './proposal-confirm-dialog';
import { PlanApproveDialog } from './plan-approve-dialog';
import type { PlanDialogModel, PlanStep } from './plan-model';
import { primaryActionLabel, primaryStyle, type ProposalView } from './workbench-model';

type RowProposal = ProposalView & { proposalRevision: number };
export type PlanProposalRow = { id: number; proposalRevision?: number } & Record<string, unknown>;

function findRow(proposals: PlanProposalRow[], proposalId: number): RowProposal | null {
  const row = proposals.find((item) => item.id === proposalId);
  return row ? (row as unknown as RowProposal) : null;
}

export function useRetryDialog(
  proposals: PlanProposalRow[],
  retry: (stepNo: number, confirm?: true) => Promise<string>,
  viewSteps: PlanStep[],
): {
  open: boolean;
  proposal: ProposalView | null;
  confirmRef: React.RefObject<{ id: number; revision: number } | null>;
  onOpenChange(open: boolean): void;
  onConfirm(): void;
  request(stepNo: number): Promise<void>;
} {
  const [retryProposal, setRetryProposal] = React.useState<RowProposal | null>(null);
  const confirmRef = React.useRef<{ id: number; revision: number } | null>(null);
  const onOpenChange = React.useCallback((open: boolean) => {
    if (open) return;
    // 确认按钮先触发 onOpenChange(false) 再调用 onConfirm；确认值在 onConfirm 消费后清除，
    // 取消时残留的旧值不会被读取（下次 request 会覆盖并重新打开弹窗）。
    setRetryProposal(null);
  }, []);
  const onConfirm = React.useCallback(() => {
    const proposal = retryProposal;
    setRetryProposal(null);
    const bound = confirmRef.current;
    confirmRef.current = null;
    if (proposal === null || bound === null || bound.id !== proposal.id) return;
    const step = viewSteps.find((item) => item.proposalId === proposal.id);
    if (step) void retry(step.stepNo, true);
  }, [retry, retryProposal, viewSteps]);
  const request = React.useCallback(
    async (stepNo: number) => {
      const result = await retry(stepNo);
      if (result !== 'needs_confirm') return;
      const step = viewSteps.find((item) => item.stepNo === stepNo);
      const row = step ? findRow(proposals, step.proposalId) : null;
      if (!row) return;
      confirmRef.current = { id: row.id, revision: row.proposalRevision };
      setRetryProposal(row);
    },
    [proposals, retry, viewSteps],
  );
  return {
    open: retryProposal !== null,
    proposal: retryProposal,
    confirmRef,
    onOpenChange,
    onConfirm,
    request,
  };
}

export function PlanDialogs({
  view,
  dialog,
  retryDialog,
  confirmOpen,
  setConfirmOpen,
  confirmRef,
  onConfirmAll,
  primaryRef,
}: {
  view: { runId: number };
  dialog: PlanDialogModel;
  retryDialog: ReturnType<typeof useRetryDialog>;
  confirmOpen: boolean;
  setConfirmOpen(open: boolean): void;
  confirmRef: React.RefObject<{ runId: number } | null>;
  onConfirmAll(): void;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
}): React.ReactElement {
  const retryProposal = retryDialog.proposal;
  return (
    <>
      <PlanApproveDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open);
          if (!open) confirmRef.current = null;
        }}
        runId={view.runId}
        title={dialog.title}
        body={dialog.body}
        items={dialog.items}
        confirmRef={confirmRef}
        onConfirm={onConfirmAll}
        returnFocusRef={primaryRef}
      />
      {retryProposal !== null ? (
        <ProposalConfirmDialog
          open={retryDialog.open}
          onOpenChange={retryDialog.onOpenChange}
          proposal={retryProposal}
          primaryLabel={primaryActionLabel(retryProposal)}
          style={primaryStyle(retryProposal)}
          confirmRef={retryDialog.confirmRef}
          onConfirm={retryDialog.onConfirm}
          returnFocusRef={primaryRef}
        />
      ) : null}
    </>
  );
}
