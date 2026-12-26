/**
 * 提案按钮矩阵（批次 4，02-ui §6.7）：次按钮（修改/取消/拒绝/查看/重试/重新生成/
 * 去设置）与主按钮（批准执行）按状态段渲染。拆分自 proposal-actions.tsx
 * （批次 4 收尾，只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { FailureCopy, PrimaryStyle, ProposalView } from './workbench-model';
import { buttonStyleClass } from './workbench-model';

interface StageButtonDeps {
  inFlight: boolean;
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
  onSubmit,
  onPrefill,
}: StageButtonDeps & { proposal: ProposalView }): React.ReactElement | null {
  if (proposal.status !== 'pending') return null;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={inFlight}
        onClick={() => onPrefill(`修改提案 ${proposal.number}：`, null)}
      >
        修改描述
      </Button>
      <Button variant="ghost" size="sm" disabled={inFlight} onClick={() => onSubmit('cancel')}>
        取消
      </Button>
    </>
  );
}

/** 待审批态：拒绝、修改描述（新建类预填）/ 查看内容与查看改动与影响（展开收起内容区）。 */
function AwaitingStageButtons({
  proposal,
  inFlight,
  onSubmit,
  onPrefill,
  contentOpen,
  onToggleContent,
}: StageButtonDeps & { proposal: ProposalView }): React.ReactElement | null {
  if (proposal.status !== 'awaiting_approval') return null;
  const isCreate = proposal.kind === 'create' && proposal.risk !== 'delete';
  const inspectLabel =
    proposal.risk === 'delete' || proposal.kind === 'delete' || proposal.kind === 'batch'
      ? '查看内容'
      : '查看改动与影响';
  return (
    <>
      <Button variant="ghost" size="sm" disabled={inFlight} onClick={() => onSubmit('reject')}>
        拒绝
      </Button>
      {isCreate ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={inFlight}
          onClick={() => onPrefill(`修改提案 ${proposal.number}：`, null)}
        >
          修改描述
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          disabled={inFlight}
          aria-expanded={contentOpen === true}
          onClick={() => onToggleContent?.()}
          data-testid="proposal-toggle-content"
        >
          {inspectLabel}
        </Button>
      )}
    </>
  );
}

/** 失败态：查看详情、重试执行、重新生成、去设置。 */
function FailedStageButtons({
  proposal,
  inFlight,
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
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => onShowFeedback('')}>
        查看详情
      </Button>
      {failure?.actions.includes('retry') ? (
        <Button variant="ghost" size="sm" disabled={inFlight} onClick={() => onSubmit('approve')}>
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
  failure,
  resultRoute,
  onSubmit,
  onPrefill,
  onShowFeedback,
  contentOpen,
  onToggleContent,
}: StageButtonDeps & {
  proposal: ProposalView;
  failure: FailureCopy | null;
  resultRoute: string | null;
  onShowFeedback(value: string): void;
}): React.ReactElement {
  return (
    <>
      <PendingStageButtons
        proposal={proposal}
        inFlight={inFlight}
        onSubmit={onSubmit}
        onPrefill={onPrefill}
      />
      <AwaitingStageButtons
        proposal={proposal}
        inFlight={inFlight}
        onSubmit={onSubmit}
        onPrefill={onPrefill}
        contentOpen={contentOpen}
        onToggleContent={onToggleContent}
      />
      {proposal.status === 'completed' && resultRoute !== null ? (
        <Button variant="ghost" size="sm" onClick={() => window.location.assign(resultRoute)}>
          查看结果
        </Button>
      ) : null}
      <FailedStageButtons
        proposal={proposal}
        inFlight={inFlight}
        failure={failure}
        onSubmit={onSubmit}
        onPrefill={onPrefill}
        onShowFeedback={onShowFeedback}
      />
    </>
  );
}

/** 主按钮区：可操作时的批准执行与执行中占位（不可点状态而非原生禁用，焦点不丢）。 */
export function ProposalPrimaryButtons({
  editable,
  inFlight,
  style,
  primaryLabel,
  status,
  onPrimary,
}: {
  editable: boolean;
  inFlight: boolean;
  style: PrimaryStyle;
  primaryLabel: string;
  status: string;
  onPrimary(): void;
}): React.ReactElement {
  return (
    <>
      {editable ? (
        <Button
          variant="secondary"
          aria-disabled={inFlight}
          onClick={() => {
            if (inFlight) return;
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
