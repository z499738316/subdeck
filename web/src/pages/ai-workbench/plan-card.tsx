/**
 * 计划区（Phase 4 批 6，02-ui §3.1 / §3.2）：运行卡片内正文分组（无卡底无边框）；
 * 懒查询计划视图、渲染步骤卡与区尾、整体确认弹窗与重试确认弹窗。
 */
import * as React from 'react';
import { StatusChip } from '@/components/common/status-chip';
import { InlineError } from '@/components/common/inline-error';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import { PlanStepCard } from './plan-step';
import { PlanFooter } from './plan-footer';
import { PlanDialogs, useRetryDialog, type PlanProposalRow } from './plan-dialogs';
import {
  isPlanBusy,
  planDialogModel,
  planStatusTone,
  stepBlockedReason,
  type PlanStep,
  type PlanView,
} from './plan-model';
import { useRunPlan } from './use-run-plan';
import type { ProposalView } from './workbench-model';
import type { useProposalActions } from './use-proposal-actions';

type ProposalActionsApi = ReturnType<typeof useProposalActions>;
type PrefillFn = (
  prefix: string,
  reference: { type: string; id: string; label: string } | null,
) => void;
type OpenResultFn = (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;

export interface RunPlanSectionProps {
  run: AiWorkbenchRunView;
  proposals: PlanProposalRow[];
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: OpenResultFn;
  announce(text: string, urgent?: boolean): void;
}

function fallbackProposal(step: PlanStep): ProposalView {
  const base = {
    id: step.proposalId,
    number: step.number,
    toolName: step.toolName,
    kind: step.kind,
    targetType: '',
    targetId: null,
    title: step.title,
    status: step.status,
    statusLabel: step.statusLabel,
    risk: step.risk,
    elevated: step.elevated,
    requiresConfirm: step.requiresConfirm,
    summary: step.summary,
    proposalRevision: 1,
    retryable: step.retryable,
    payload: null,
    diff: null,
    snapshotReserved: false,
    execResult: null,
  };
  return base as unknown as ProposalView;
}

function proposalRowOf(proposals: PlanProposalRow[], proposalId: number): ProposalView | null {
  const row = proposals.find((item) => item.id === proposalId);
  return row ? (row as unknown as ProposalView) : null;
}

function PlanLoading(): React.ReactElement {
  return (
    <section
      data-testid="plan-card-loading"
      role="status"
      aria-busy="true"
      aria-label="计划加载中"
      className="mt-3 space-y-2"
    >
      <div className="sd-skeleton h-5 w-44" />
      {[0, 1, 2].map((index) => (
        <div key={index} className="sd-skeleton h-28 w-full" />
      ))}
    </section>
  );
}

function usePlanLocate(sectionRef: React.RefObject<HTMLElement | null>): (stepNo: number) => void {
  return React.useCallback(
    (stepNo: number) => {
      const item = sectionRef.current?.querySelector<HTMLElement>(
        `[data-testid="plan-step"][data-step-no="${stepNo}"]`,
      );
      if (!item) return;
      item.scrollIntoView({ block: 'nearest' });
      item.querySelector<HTMLElement>('[data-testid="proposal-status-label"]')?.focus();
    },
    [sectionRef],
  );
}

function usePlanConfirm(
  view: PlanView,
  plan: ReturnType<typeof useRunPlan>,
  headingRef: React.RefObject<HTMLHeadingElement | null>,
): {
  confirmOpen: boolean;
  setConfirmOpen(open: boolean): void;
  confirmRef: React.RefObject<{ runId: number } | null>;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
  onApprove(): void;
  onConfirmAll(): void;
} {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const confirmRef = React.useRef<{ runId: number } | null>(null);
  const primaryRef = React.useRef<HTMLButtonElement | null>(null);
  const onApprove = React.useCallback(() => {
    confirmRef.current = { runId: view.runId };
    setConfirmOpen(true);
  }, [view.runId]);
  const onConfirmAll = React.useCallback(() => {
    void (async () => {
      await plan.approveAll();
      headingRef.current?.focus();
    })();
  }, [headingRef, plan]);
  return { confirmOpen, setConfirmOpen, confirmRef, primaryRef, onApprove, onConfirmAll };
}

function PlanHeading({
  view,
  headingRef,
}: {
  view: PlanView;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}): React.ReactElement {
  return (
    <h3
      ref={headingRef}
      id={`plan-title-${view.runId}`}
      tabIndex={-1}
      className="flex flex-wrap items-center gap-2 text-sm font-medium text-text focus-visible:outline-2 focus-visible:outline-focus-ring"
    >
      <span>计划 · {view.stepCount} 步 ·</span>{' '}
      <StatusChip tone={planStatusTone(view.status)}>{view.statusLabel}</StatusChip>
    </h3>
  );
}

function PlanStepsList({
  view,
  proposals,
  locked,
  actions,
  onPrefill,
  onOpenResult,
}: {
  view: PlanView;
  proposals: PlanProposalRow[];
  locked: boolean;
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: OpenResultFn;
}): React.ReactElement {
  return (
    <ol data-testid="plan-steps" className="mt-2 space-y-2">
      {view.steps.map((step) => (
        <PlanStepCard
          key={step.stepNo}
          proposal={proposalRowOf(proposals, step.proposalId) ?? fallbackProposal(step)}
          meta={{
            stepNo: step.stepNo,
            dependsOnStep: step.dependsOnStep,
            dryRunDeferred: step.dryRunDeferred,
          }}
          blocked={stepBlockedReason(view, step)}
          locked={locked}
          actions={actions}
          onPrefill={onPrefill}
          onOpenResult={onOpenResult}
        />
      ))}
    </ol>
  );
}

function PlanFooterConnected({
  view,
  plan,
  onApprove,
  onRetry,
  onLocate,
  primaryRef,
}: {
  view: PlanView;
  plan: ReturnType<typeof useRunPlan>;
  onApprove(): void;
  onRetry(stepNo: number): void;
  onLocate(stepNo: number): void;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
}): React.ReactElement {
  return (
    <PlanFooter
      view={view}
      approving={plan.approving}
      approveError={plan.approveError}
      timeoutNotice={plan.timeoutNotice}
      canceling={plan.canceling}
      cancelError={plan.cancelError}
      retryingId={plan.retryingId}
      onApproveAll={onApprove}
      onRetry={onRetry}
      onCancelRemaining={() => void plan.cancelRemaining()}
      onRefresh={plan.refetch}
      onLocate={onLocate}
      primaryRef={primaryRef}
    />
  );
}

function PlanBody({
  view,
  proposals,
  plan,
  actions,
  onPrefill,
  onOpenResult,
  headingRef,
  sectionRef,
}: {
  view: PlanView;
  proposals: PlanProposalRow[];
  plan: ReturnType<typeof useRunPlan>;
  actions: ProposalActionsApi;
  onPrefill: PrefillFn;
  onOpenResult?: OpenResultFn;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  sectionRef: React.RefObject<HTMLElement | null>;
}): React.ReactElement {
  const dialog = planDialogModel(view);
  const confirm = usePlanConfirm(view, plan, headingRef);
  const retryDialog = useRetryDialog(proposals, plan.retryStep, view.steps);
  const onLocate = usePlanLocate(sectionRef);
  return (
    <section
      ref={sectionRef}
      data-testid="plan-card"
      aria-labelledby={`plan-title-${view.runId}`}
      className="mt-3"
    >
      <PlanHeading view={view} headingRef={headingRef} />
      <PlanStepsList
        view={view}
        proposals={proposals}
        locked={plan.approving || plan.canceling || isPlanBusy(view)}
        actions={actions}
        onPrefill={onPrefill}
        onOpenResult={onOpenResult}
      />
      <PlanFooterConnected
        view={view}
        plan={plan}
        onApprove={confirm.onApprove}
        onRetry={(stepNo) => void retryDialog.request(stepNo)}
        onLocate={onLocate}
        primaryRef={confirm.primaryRef}
      />
      <PlanDialogs
        view={view}
        dialog={dialog}
        retryDialog={retryDialog}
        confirmOpen={confirm.confirmOpen}
        setConfirmOpen={confirm.setConfirmOpen}
        confirmRef={confirm.confirmRef}
        onConfirmAll={confirm.onConfirmAll}
        primaryRef={confirm.primaryRef}
      />
    </section>
  );
}

export function RunPlanSection({
  run,
  proposals,
  actions,
  onPrefill,
  onOpenResult,
  announce,
}: RunPlanSectionProps): React.ReactElement | null {
  const plan = useRunPlan({ run, proposals, actions, announce });
  const headingRef = React.useRef<HTMLHeadingElement | null>(null);
  const sectionRef = React.useRef<HTMLElement | null>(null);
  if (run.status === 'running') return null;
  if (plan.isLoading) return <PlanLoading />;
  if (plan.isError) {
    return (
      <section data-testid="plan-card" aria-label="计划" className="mt-3">
        <InlineError message="计划读取失败" onRetry={plan.refetch} testId="plan-error" />
      </section>
    );
  }
  if (plan.view === null) return null;
  return (
    <PlanBody
      view={plan.view}
      proposals={proposals}
      plan={plan}
      actions={actions}
      onPrefill={onPrefill}
      onOpenResult={onOpenResult}
      headingRef={headingRef}
      sectionRef={sectionRef}
    />
  );
}
