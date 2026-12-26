/**
 * 待审批抽屉条目（批次 4 收尾拆分，02-ui §6.8）：编号+标题+状态、运行号与时间；
 * 点击整条定位到所属对话与运行卡片。拆分自 approvals-drawer.tsx（只挪结构）。
 */
import * as React from 'react';
import { Lock } from 'lucide-react';
import { StatusChip } from '@/components/common/status-chip';
import type { PendingApprovals } from './use-pending-approvals';

export interface ApprovalsItemProps {
  item: PendingApprovals['proposals'][number];
  onLocate(item: PendingApprovals['proposals'][number]): void;
}

export function ApprovalsItem({ item, onLocate }: ApprovalsItemProps): React.ReactElement {
  return (
    <li>
      <button
        type="button"
        onClick={() => onLocate(item)}
        className="w-full rounded-sm border border-border px-3 py-2 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus-ring"
        data-testid="approvals-item"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate">
            <code className="mr-1 font-mono text-meta">{item.number}</code>
            {item.title}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {item.requiresConfirm ? <Lock aria-hidden className="size-3.5 text-warn" /> : null}
            <StatusChip tone="warn">{item.status === 'pending' ? '待确认' : '待审批'}</StatusChip>
          </span>
        </div>
        <div className="mt-0.5 text-meta text-muted">
          {item.runId !== null ? `运行 #${item.runId} · ` : ''}
          {new Date(item.createdAt).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </div>
      </button>
    </li>
  );
}
