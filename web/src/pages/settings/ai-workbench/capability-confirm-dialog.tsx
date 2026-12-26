/**
 * 能力开关确认弹窗（批次 4 返工 M-6 + 助理裁决取舍 9）：与提案二次确认同形态
 * （AlertDialog，取消为初始焦点，确认前零请求）。
 * - 「重新确认」：逾期能力（stale）显式启用必须经警告框说明后果；
 * - 「启用」：标高危或删除类能力启用前确认（该能力将可被 AI 按角色触发，每次执行
 *   仍须在提案卡片上审批确认）。
 */
import * as React from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { CapabilityRow } from './capability-row';

export type CapabilityConfirmKind = 'reconfirm' | 'enable-risk';

export interface CapabilityConfirmDialogProps {
  kind: CapabilityConfirmKind | null;
  row: CapabilityRow | null;
  onCancel(): void;
  onConfirm(): void;
}

function titleOf(kind: CapabilityConfirmKind, row: CapabilityRow): string {
  if (kind === 'reconfirm') return `重新确认 ${row.toolName}？`;
  return `启用 ${row.toolName}？`;
}

function bodyOf(kind: CapabilityConfirmKind, row: CapabilityRow): string {
  if (kind === 'reconfirm') {
    return '能力定义自上次确认后有变化；重新确认后，指定角色可以继续使用。';
  }
  if (row.risk === 'delete') {
    return '启用后 AI 可按已指定角色生成删除提案；删除不可恢复，每次执行仍需在提案卡片上经二次确认。';
  }
  return '该能力标为高危：启用后 AI 可按已指定角色生成提案；每次执行仍需在提案卡片上经二次确认。';
}

function confirmLabelOf(kind: CapabilityConfirmKind): string {
  return kind === 'reconfirm' ? '重新确认' : '启用';
}

export function CapabilityConfirmDialog({
  kind,
  row,
  onCancel,
  onConfirm,
}: CapabilityConfirmDialogProps): React.ReactElement | null {
  if (kind === null || row === null) return null;
  const danger = kind === 'enable-risk' && row.risk === 'delete';
  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialogContent data-testid="capability-confirm-dialog">
        <AlertDialogTitle>{titleOf(kind, row)}</AlertDialogTitle>
        <AlertDialogDescription>{bodyOf(kind, row)}</AlertDialogDescription>
        <AlertDialogCancel>取消</AlertDialogCancel>
        <AlertDialogAction
          className={danger ? 'bg-danger text-on-danger' : undefined}
          data-testid="capability-confirm-accept"
          onClick={(event) => {
            event.preventDefault();
            onConfirm();
          }}
        >
          {confirmLabelOf(kind)}
        </AlertDialogAction>
      </AlertDialogContent>
    </AlertDialog>
  );
}
