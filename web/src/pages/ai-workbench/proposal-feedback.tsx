/**
 * 提案状态提示行（批次 4，02-ui §6.7）：操作失败反馈、失败原因、拒绝/取消记录、
 * 执行结果。拆分自 proposal-actions.tsx（批次 4 收尾，只挪结构，不改文案）。
 */
import * as React from 'react';
import { AlertTriangle } from 'lucide-react';
import { ProposalFoldText } from './proposal-fold-text';
import type { FailureCopy, ProposalView } from './workbench-model';

function formatStamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function NoteLine({ testId, text }: { testId: string; text: string }): React.ReactElement {
  return (
    <div data-testid={testId} className="mt-1 text-meta text-muted">
      <ProposalFoldText text={text} />
    </div>
  );
}

function WarningLine({ text }: { text: string }): React.ReactElement {
  return (
    <div
      data-testid="proposal-exec-warning"
      className="mt-1 flex min-w-0 items-start gap-1 text-meta text-warn"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1 break-words">
        <ProposalFoldText text={text} />
      </div>
    </div>
  );
}

function CompletedResultNotes({ proposal }: { proposal: ProposalView }): React.ReactElement | null {
  if (proposal.status !== 'completed' || proposal.execResult === null) return null;
  const message = proposal.execResult?.message;
  const warnings = Array.isArray(proposal.execResult?.warnings)
    ? proposal.execResult.warnings.filter((item): item is string => typeof item === 'string')
    : [];
  if (typeof message === 'string' && message !== '') {
    return (
      <>
        <NoteLine testId="proposal-exec-notes" text={message} />
        {warnings.map((warning, index) => (
          <WarningLine key={index} text={warning} />
        ))}
      </>
    );
  }
  if (warnings.length > 0) {
    return (
      <>
        {warnings.map((warning, index) => (
          <WarningLine key={index} text={warning} />
        ))}
      </>
    );
  }
  return <p className="mt-1 text-meta text-muted">执行完成</p>;
}

export function ProposalFeedbackMessages({
  proposal,
  feedback,
  failure,
}: {
  proposal: ProposalView;
  feedback: string | null;
  failure: FailureCopy | null;
}): React.ReactElement {
  return (
    <>
      {feedback !== null && feedback !== '' ? (
        <p role="alert" className="mt-1 text-meta text-danger" data-testid="proposal-feedback">
          {feedback}
        </p>
      ) : null}
      {proposal.status === 'failed' && failure !== null ? (
        <>
          <p className="mt-1 text-meta text-muted">{failure.message}</p>
          {proposal.failureKind === 'validation_failed' &&
          typeof proposal.execResult?.message === 'string' &&
          proposal.execResult.message !== '' ? (
            <div
              className="mt-1 break-words text-meta text-muted"
              data-testid="proposal-failure-reason"
            >
              原因：
              <ProposalFoldText text={proposal.execResult.message} />
            </div>
          ) : null}
        </>
      ) : null}
      {proposal.status === 'rejected' && proposal.decidedBy !== null ? (
        <p className="mt-1 text-meta text-muted">{`${proposal.decidedBy} 拒绝 · ${formatStamp(proposal.updatedAt ?? 0)}`}</p>
      ) : null}
      {proposal.status === 'cancelled' ? (
        <p className="mt-1 text-meta text-muted">
          {proposal.decidedBy === 'system'
            ? '到期自动取消'
            : proposal.decidedBy !== null
              ? `${proposal.decidedBy} 取消 · ${formatStamp(proposal.updatedAt ?? 0)}`
              : ''}
        </p>
      ) : null}
      <CompletedResultNotes proposal={proposal} />
    </>
  );
}
