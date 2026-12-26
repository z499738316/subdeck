/**
 * 提案二次确认弹窗（批次 4，T18-01/02，警告框）：确认值只由弹窗确认按钮的点击
 * 产生（绑定提案 id 与版本号、用后即弃）；取消为初始焦点；任何失败重试都不自动
 * 补确认。拆分自 proposal-actions.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import { objectNameFromTitle } from './use-composer-draft';
import { buttonStyleClass } from './workbench-model';
import type { PrimaryStyle, ProposalView } from './workbench-model';

export interface ProposalConfirmDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  proposal: ProposalView;
  primaryLabel: string;
  style: PrimaryStyle;
  /** 打开弹窗时携带的确认值（提案 id + 版本号），确认时校验后用后即弃。 */
  confirmRef: React.RefObject<{ id: number; revision: number } | null>;
  /** 弹窗确认按钮点击（confirm=true 的提交）。 */
  onConfirm(): void;
}

export function ProposalConfirmDialog({
  open,
  onOpenChange,
  proposal,
  primaryLabel,
  style,
  confirmRef,
  onConfirm,
}: ProposalConfirmDialogProps): React.ReactElement {
  const objectName =
    objectNameFromTitle(proposal.title) ??
    (proposal.title === undefined || proposal.title === '' ? proposal.number : proposal.title);
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="proposal-confirm-dialog">
        <AlertDialogTitle>
          {primaryLabel}「{objectName}」？
        </AlertDialogTitle>
        <AlertDialogDescription asChild>
          <div>
            <p className="line-clamp-2">{proposal.summary}</p>
            <p className="mt-1">
              {proposal.risk === 'delete' || proposal.kind === 'delete'
                ? '删除后无法在界面撤销；删除前保留快照，用于审计和人工恢复'
                : '确认后立即执行，执行结果写入审计'}
            </p>
          </div>
        </AlertDialogDescription>
        <AlertDialogCancel>取消</AlertDialogCancel>
        <AlertDialogAction
          className={buttonStyleClass(style)}
          data-testid="proposal-confirm-accept"
          onClick={(event) => {
            // 确认值只在这里产生（闭包局部变量），绑定提案 id 与版本号，用后即弃。
            const bound = confirmRef.current;
            event.preventDefault();
            onOpenChange(false);
            if (bound === null || bound.id !== proposal.id) return;
            onConfirm();
          }}
        >
          {primaryLabel}
        </AlertDialogAction>
      </AlertDialogContent>
    </AlertDialogPrimitive.Root>
  );
}
