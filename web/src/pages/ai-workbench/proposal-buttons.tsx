/**
 * 提案按钮矩阵（批次 4，02-ui §6.7）：次按钮（修改/取消/拒绝/查看/重试/重新生成/
 * 去设置）与主按钮（批准执行）按状态段渲染。拆分自 proposal-actions.tsx
 * （批次 4 收尾，只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { FailureCopy, PrimaryStyle, ProposalView, ResultTarget } from './workbench-model';
import { buttonStyleClass } from './workbench-model';
import { PLAN_STEP_BLOCKED_TEXT, PLAN_STOPPED_TEXT } from './workbench-model';

interface StageButtonDeps {
  inFlight: boolean;
  /** 计划内步骤：执行中 / 整体确认在途，全部按钮不可点（保持可聚焦）。 */
  locked?: boolean;
  /** adopt 待审批态「查看草稿」：打开产出抽屉并停在取证草稿页签。 */
  onViewDraft?: () => void;
  /** 提交（confirm=undefined；弹窗确认走独立回调）。 */
  onSubmit(kind: 'approve' | 'reject' | 'cancel'): void;
  onPrefill(prefix: string, reference: { type: string; id: string; label: string } | null): void;
  /** 展开/收起内容区（02-ui §6.7：待审批默认收起，经「查看改动与影响/查看内容」展开）。 */
  contentOpen?: boolean;
  onToggleContent?: () => void;
}

/** 待确认态：修改描述、取消。 */
function PendingStageButtons({
  proposal,
  inFlight,
  locked = false,
  onSubmit,
  onPrefill,
}: StageButtonDeps & { proposal: ProposalView }): React.ReactElement | null {
  if (proposal.status !== 'pending') return null;
  const guard = locked || inFlight;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={inFlight}
        aria-disabled={guard || undefined}
        onClick={() => {
          if (guard) return;
          onPrefill(`修改提案 ${proposal.number}：`, null);
        }}
      >
        修改描述
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={inFlight}
        aria-disabled={guard || undefined}
        onClick={() => {
          if (guard) return;
          onSubmit('cancel');
        }}
      >
        取消
      </Button>
    </>
  );
}

/** 待审批态：拒绝、修改描述（新建类预填）/ 查看内容与查看改动与影响（展开收起内容区）。 */
function AwaitingRejectEdit({
  proposal,
  inFlight,
  guard,
  onSubmit,
  onPrefill,
}: {
  proposal: ProposalView;
  inFlight: boolean;
  guard: boolean;
  onSubmit(kind: 'approve' | 'reject' | 'cancel'): void;
  onPrefill(prefix: string, reference: { type: string; id: string; label: string } | null): void;
}): React.ReactElement {
  const isCreate = proposal.kind === 'create' && proposal.risk !== 'delete';
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={inFlight}
        aria-disabled={guard || undefined}
        onClick={() => {
          if (guard) return;
          onSubmit('reject');
        }}
      >
        拒绝
      </Button>
      {isCreate ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={inFlight}
          aria-disabled={guard || undefined}
          onClick={() => {
            if (guard) return;
            onPrefill(`修改提案 ${proposal.number}：`, null);
          }}
        >
          修改描述
        </Button>
      ) : null}
    </>
  );
}

function AwaitingInspectButtons({
  proposal,
  inFlight,
  guard,
  onToggleContent,
  contentOpen,
  onViewDraft,
}: {
  proposal: ProposalView;
  inFlight: boolean;
  guard: boolean;
  onToggleContent?(): void;
  contentOpen?: boolean;
  onViewDraft?: () => void;
}): React.ReactElement | null {
  if (proposal.kind === 'create' && proposal.risk !== 'delete') return null;
  const inspectLabel =
    proposal.risk === 'delete' || proposal.kind === 'delete' || proposal.kind === 'batch'
      ? '查看内容'
      : '查看改动与影响';
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={inFlight}
        aria-disabled={guard || undefined}
        aria-expanded={contentOpen === true}
        onClick={() => {
          if (guard) return;
          onToggleContent?.();
        }}
        data-testid="proposal-toggle-content"
      >
        {inspectLabel}
      </Button>
      {onViewDraft ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={inFlight}
          aria-disabled={guard || undefined}
          data-testid="proposal-view-draft"
          onClick={() => {
            if (guard) return;
            onViewDraft();
          }}
        >
          查看草稿
        </Button>
      ) : null}
    </>
  );
}

function AwaitingStageButtons({
  proposal,
  inFlight,
  locked = false,
  onSubmit,
  onPrefill,
  onViewDraft,
  contentOpen,
  onToggleContent,
}: StageButtonDeps & { proposal: ProposalView }): React.ReactElement | null {
  if (proposal.status !== 'awaiting_approval') return null;
  const guard = locked || inFlight;
  return (
    <>
      <AwaitingRejectEdit
        proposal={proposal}
        inFlight={inFlight}
        guard={guard}
        onSubmit={onSubmit}
        onPrefill={onPrefill}
      />
      <AwaitingInspectButtons
        proposal={proposal}
        inFlight={inFlight}
        guard={guard}
        onToggleContent={onToggleContent}
        contentOpen={contentOpen}
        onViewDraft={onViewDraft}
      />
    </>
  );
}

/** 失败态：查看详情、重试执行、重新生成、去设置。 */
function FailedStageButtons({
  proposal,
  inFlight,
  locked = false,
  failure,
  onSubmit,
  onPrefill,
  onShowFeedback,
}: StageButtonDeps & {
  proposal: ProposalView;
  failure: FailureCopy | null;
  onShowFeedback(value: string): void;
}): React.ReactElement | null {
  if (proposal.status !== 'failed') return null;
  const guard = locked || inFlight;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => onShowFeedback('')}>
        查看详情
      </Button>
      {failure?.actions.includes('retry') ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={inFlight}
          aria-disabled={guard || undefined}
          onClick={() => {
            if (guard) return;
            onSubmit('approve');
          }}
        >
          重试执行
        </Button>
      ) : null}
      {failure?.actions.includes('regenerate') ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onPrefill(`重新生成提案 ${proposal.number}：`, null)}
        >
          重新生成
        </Button>
      ) : null}
      {failure?.actions.includes('settings') ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            window.location.assign('#/settings?section=ai-workbench&panel=capabilities')
          }
        >
          去设置
        </Button>
      ) : null}
    </>
  );
}

/** 次按钮区（按提案状态分段渲染）。 */
export function ProposalSecondaryButtons({
  proposal,
  inFlight,
  locked = false,
  failure,
  result,
  onOpenResult,
  onSubmit,
  onPrefill,
  onShowFeedback,
  contentOpen,
  onToggleContent,
  onViewDraft,
}: StageButtonDeps & {
  proposal: ProposalView;
  failure: FailureCopy | null;
  result: ResultTarget | null;
  onOpenResult(target: ResultTarget): void;
  onShowFeedback(value: string): void;
}): React.ReactElement {
  const deps = { inFlight, locked, onSubmit, onPrefill };
  return (
    <>
      <PendingStageButtons proposal={proposal} {...deps} />
      <AwaitingStageButtons
        proposal={proposal}
        {...deps}
        contentOpen={contentOpen}
        onToggleContent={onToggleContent}
        onViewDraft={onViewDraft}
      />
      {proposal.status === 'completed' && result !== null ? (
        <Button
          variant="ghost"
          size="sm"
          aria-disabled={locked || inFlight || undefined}
          onClick={() => {
            if (locked || inFlight) return;
            onOpenResult(result);
          }}
        >
          查看结果
        </Button>
      ) : null}
      <FailedStageButtons
        proposal={proposal}
        {...deps}
        failure={failure}
        onShowFeedback={onShowFeedback}
      />
    </>
  );
}

function blockedReasonOf(blocked?: 'step_blocked' | 'plan_stopped'): string | undefined {
  if (blocked === 'step_blocked') return PLAN_STEP_BLOCKED_TEXT;
  if (blocked === 'plan_stopped') return PLAN_STOPPED_TEXT;
  return undefined;
}

/** 主按钮区：可操作时的批准执行与执行中占位（不可点状态而非原生禁用，焦点不丢）。 */
export function ProposalPrimaryButtons({
  editable,
  inFlight,
  style,
  primaryLabel,
  status,
  onPrimary,
  primaryRef,
  blocked,
  locked = false,
  blockedNoteId,
}: {
  editable: boolean;
  inFlight: boolean;
  style: PrimaryStyle;
  primaryLabel: string;
  status: string;
  onPrimary(): void;
  primaryRef?: React.RefObject<HTMLButtonElement | null>;
  blocked?: 'step_blocked' | 'plan_stopped';
  locked?: boolean;
  blockedNoteId?: string;
}): React.ReactElement {
  const blockedText = blockedReasonOf(blocked);
  const unavailable = locked || blocked !== undefined;
  return (
    <>
      {editable ? (
        <Button
          ref={primaryRef}
          variant="secondary"
          aria-disabled={inFlight || unavailable}
          aria-describedby={blocked !== undefined ? blockedNoteId : undefined}
          title={blockedText}
          onClick={() => {
            if (inFlight || unavailable) return;
            onPrimary();
          }}
          className={`ml-auto ${buttonStyleClass(style)}`}
          data-testid="proposal-primary"
        >
          {inFlight ? '执行中…' : primaryLabel}
        </Button>
      ) : null}
      {status === 'executing' ? (
        <Button
          variant="secondary"
          aria-disabled
          className="ml-auto"
          data-testid="proposal-executing"
        >
          执行中
        </Button>
      ) : null}
    </>
  );
}
