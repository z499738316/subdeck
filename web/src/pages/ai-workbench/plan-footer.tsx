/**
 * 计划区尾（Phase 4 批 6，02-ui §3.1）：10 条规则呈现、停点定位、重试引导、
 * 取消剩余步骤与错误 / 超时提示行。按钮与文案逐字冻结。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import {
  planFooterState,
  planStopInfo,
  retryGuideText,
  stopSupplementText,
  type PlanStopInfo,
  type PlanView,
} from './plan-model';

export interface PlanFooterProps {
  view: PlanView;
  approving: boolean;
  approveError: string | null;
  timeoutNotice: boolean;
  canceling: boolean;
  cancelError: string | null;
  retryingId: number | null;
  onApproveAll(): void;
  onRetry(stepNo: number): void;
  onCancelRemaining(): void;
  onRefresh(): void;
  onLocate(stepNo: number): void;
  primaryRef: React.RefObject<HTMLButtonElement | null>;
}

const STOP_SUFFIX: Record<string, string> = {
  stopped: '执行失败',
  rejected: '拒绝',
  cancelled: '取消',
};

function LocateButton({
  stepNo,
  onLocate,
}: {
  stepNo: number;
  onLocate(stepNo: number): void;
}): React.ReactElement {
  return (
    <button
      type="button"
      data-testid="plan-locate-step"
      aria-label={`定位到第 ${stepNo} 步`}
      className="group/hit inline-flex items-center text-inherit underline decoration-border-strong underline-offset-2 hover:text-text focus-visible:outline-2 focus-visible:outline-focus-ring max-lg:focus-visible:outline-none! max-lg:-my-[calc((var(--tap-min)-1lh)/2)] max-lg:min-h-[var(--tap-min)]"
      onClick={() => onLocate(stepNo)}
    >
      <span className="max-lg:group-focus-visible/hit:outline-2 max-lg:group-focus-visible/hit:outline-offset-2 max-lg:group-focus-visible/hit:outline-focus">
        第 {stepNo} 步
      </span>
    </button>
  );
}

export function PlanStopNote({
  stop,
  onLocate,
}: {
  stop: PlanStopInfo;
  onLocate(stepNo: number): void;
}): React.ReactElement {
  if (stop.kind === 'cancelled_all' || stop.stepNo === null) {
    return (
      <p data-testid="plan-stop-note" className="text-meta text-text-soft">
        计划取消
      </p>
    );
  }
  return (
    <p data-testid="plan-stop-note" className="text-meta text-text-soft">
      计划停于
      <LocateButton stepNo={stop.stepNo} onLocate={onLocate} />：
      {STOP_SUFFIX[stop.kind] ?? stop.kind}
    </p>
  );
}

function RefreshButton({ onRefresh }: { onRefresh(): void }): React.ReactElement {
  return (
    <Button variant="secondary" size="sm" data-testid="plan-refresh" onClick={onRefresh}>
      刷新
    </Button>
  );
}

function CancelRemainingButton({
  canceling,
  onCancelRemaining,
}: {
  canceling: boolean;
  onCancelRemaining(): void;
}): React.ReactElement {
  return (
    <Button
      variant="secondary"
      size="sm"
      data-testid="plan-cancel-remaining"
      aria-disabled={canceling || undefined}
      onClick={() => {
        if (canceling) return;
        onCancelRemaining();
      }}
    >
      {canceling ? '取消中…' : '取消剩余步骤'}
    </Button>
  );
}

function ApprovalActions({
  props,
  state,
}: {
  props: PlanFooterProps;
  state: ReturnType<typeof planFooterState>;
}): React.ReactElement | null {
  const { onApproveAll, onRefresh, primaryRef } = props;
  if (state.kind === 'approving') {
    return (
      <Button
        variant="secondary"
        size="sm"
        className="ml-auto border border-danger text-danger"
        aria-disabled
        aria-busy
        data-testid="plan-approving"
      >
        执行中…
      </Button>
    );
  }
  if (state.kind === 'approve_all') {
    return (
      <Button
        ref={primaryRef}
        variant="secondary"
        size="sm"
        data-testid="plan-approve-all"
        className="ml-auto border border-danger text-danger hover:bg-danger-soft"
        onClick={onApproveAll}
      >
        按顺序执行剩余 {state.remaining} 步
      </Button>
    );
  }
  if (state.kind === 'executing_remote') {
    return (
      <>
        <p data-testid="plan-executing-note" className="text-meta text-muted">
          计划执行中
        </p>
        <RefreshButton onRefresh={onRefresh} />
      </>
    );
  }
  if (state.kind === 'blocked') {
    return (
      <>
        <p data-testid="plan-blocked-note" className="text-meta text-muted">
          {state.text}
        </p>
        <RefreshButton onRefresh={onRefresh} />
      </>
    );
  }
  return null;
}

function RetryableStopArea({
  props,
  state,
}: {
  props: PlanFooterProps;
  state: Extract<ReturnType<typeof planFooterState>, { kind: 'retryable_stop' }>;
}): React.ReactElement {
  const { onRetry, onCancelRemaining, retryingId, canceling, view } = props;
  const step = view.steps.find((item) => item.stepNo === state.stepNo);
  const busy = retryingId !== null && retryingId === step?.proposalId;
  const stop = planStopInfo(view);
  return (
    <>
      {stop !== null ? <PlanStopNote stop={stop} onLocate={props.onLocate} /> : null}
      <p data-testid="plan-retry-guide" className="text-meta text-muted">
        {retryGuideText(state.stepNo)}
      </p>
      <Button
        variant="secondary"
        size="sm"
        aria-label={`重试第 ${state.stepNo} 步 · 重试执行`}
        aria-disabled={busy || undefined}
        data-testid="plan-retry-step"
        onClick={() => {
          if (busy) return;
          onRetry(state.stepNo);
        }}
      >
        {busy ? '执行中…' : '重试执行'}
      </Button>
      {state.remaining > 0 ? (
        <>
          <p data-testid="plan-stop-supplement" className="text-meta text-muted">
            {stopSupplementText(true)}
          </p>
          <CancelRemainingButton canceling={canceling} onCancelRemaining={onCancelRemaining} />
        </>
      ) : null}
    </>
  );
}

function HaltedArea({
  props,
  stop,
  showSupplement,
}: {
  props: PlanFooterProps;
  stop: PlanStopInfo;
  showSupplement: boolean;
}): React.ReactElement {
  return (
    <>
      <PlanStopNote stop={stop} onLocate={props.onLocate} />
      {showSupplement ? (
        <>
          <p data-testid="plan-stop-supplement" className="text-meta text-muted">
            {stopSupplementText(false)}
          </p>
          <CancelRemainingButton
            canceling={props.canceling}
            onCancelRemaining={props.onCancelRemaining}
          />
        </>
      ) : null}
    </>
  );
}

function StopActions({
  props,
  state,
}: {
  props: PlanFooterProps;
  state: ReturnType<typeof planFooterState>;
}): React.ReactElement | null {
  if (state.kind === 'retryable_stop') return <RetryableStopArea props={props} state={state} />;
  if (
    state.kind === 'stopped_remaining' ||
    state.kind === 'cancelled_remaining' ||
    state.kind === 'stopped_only'
  ) {
    return (
      <HaltedArea props={props} stop={state.stop} showSupplement={state.kind !== 'stopped_only'} />
    );
  }
  if (state.kind === 'cancelled_only') {
    return (
      <p data-testid="plan-stop-note" className="text-meta text-text-soft">
        计划取消
      </p>
    );
  }
  return null;
}

function FooterAlerts({
  approveError,
  timeoutNotice,
  cancelError,
  onRefresh,
}: {
  approveError: string | null;
  timeoutNotice: boolean;
  cancelError: string | null;
  onRefresh(): void;
}): React.ReactElement | null {
  if (approveError === null && !timeoutNotice && cancelError === null) return null;
  return (
    <div className="mt-1 flex w-full flex-col gap-1">
      {approveError !== null ? (
        <p role="alert" data-testid="plan-approve-error" className="text-meta text-danger">
          {approveError}
        </p>
      ) : null}
      {timeoutNotice ? (
        <div
          role="alert"
          data-testid="plan-timeout"
          className="flex flex-wrap items-center gap-2 text-meta text-danger"
        >
          <span>仍在执行，稍后刷新查看结果</span>
          <RefreshButton onRefresh={onRefresh} />
        </div>
      ) : null}
      {cancelError !== null ? (
        <p role="alert" data-testid="plan-cancel-error" className="text-meta text-danger">
          {cancelError}
        </p>
      ) : null}
    </div>
  );
}

export function PlanFooter(props: PlanFooterProps): React.ReactElement {
  const state = planFooterState(props.view, { approving: props.approving });
  return (
    <div data-testid="plan-footer" className="mt-2 flex flex-wrap items-center gap-2">
      <ApprovalActions props={props} state={state} />
      <StopActions props={props} state={state} />
      <FooterAlerts
        approveError={props.approveError}
        timeoutNotice={props.timeoutNotice}
        cancelError={props.cancelError}
        onRefresh={props.onRefresh}
      />
    </div>
  );
}
