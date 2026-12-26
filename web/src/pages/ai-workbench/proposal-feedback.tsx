/**
 * 提案状态提示行（批次 4，02-ui §6.7）：操作失败反馈、失败原因、拒绝/取消记录、
 * 执行结果。拆分自 proposal-actions.tsx（批次 4 收尾，只挪结构，不改文案）。
 */
import * as React from 'react';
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
        <p className="mt-1 text-meta text-muted">{failure.message}</p>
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
      {proposal.status === 'completed' && proposal.execResult !== null ? (
        <p className="mt-1 text-meta text-muted">{proposal.execResult?.message ?? '执行完成'}</p>
      ) : null}
    </>
  );
}
