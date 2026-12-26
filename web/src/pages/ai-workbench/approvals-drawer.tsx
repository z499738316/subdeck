/**
 * 待审批抽屉（批次 4，02-ui §6.8）：列出全部未决提案（≤50 取全），
 * 点击定位到所属对话与运行卡片（地址带 conversation+run、高亮、焦点到提案标题）。
 * 条目渲染拆分在 approvals-item.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import { SideDrawer } from '@/components/common/side-drawer';
import { InlineError } from '@/components/common/inline-error';
import { ApprovalsItem } from './approvals-item';
import type { PendingApprovals } from './use-pending-approvals';

export interface ApprovalsDrawerProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  pending: PendingApprovals & { refresh(): void };
  onLocate(item: PendingApprovals['proposals'][number]): void;
}

export function ApprovalsDrawer({
  open,
  onOpenChange,
  returnFocusRef,
  pending,
  onLocate,
}: ApprovalsDrawerProps): React.ReactElement {
  return (
    <SideDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="待审批"
      returnFocusRef={returnFocusRef}
      width="medium"
    >
      {pending.loadFailed ? (
        <InlineError message="待审批读取失败" onRetry={pending.refresh} testId="approvals-error" />
      ) : pending.proposals.length === 0 ? (
        <p className="py-8 text-center text-muted" data-testid="approvals-empty">
          没有待处理的提案
        </p>
      ) : (
        <ul className="space-y-2" data-testid="approvals-list">
          {pending.proposals.map((item) => (
            <ApprovalsItem key={item.id} item={item} onLocate={onLocate} />
          ))}
        </ul>
      )}
    </SideDrawer>
  );
}
