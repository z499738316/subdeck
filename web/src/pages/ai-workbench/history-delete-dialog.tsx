/**
 * 历史对话删除二次确认（批次 4 收尾拆分，02-ui §6.8）。
 * 拆分自 history-drawer.tsx（只挪结构，不改文案与 testid）。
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
import type { HistoryRow } from './history-item';

export interface HistoryDeleteDialogProps {
  target: HistoryRow | null;
  /** 关闭（不删除）。 */
  onClose(): void;
  onDelete(id: number, title: string): void;
}

export function HistoryDeleteDialog({
  target,
  onClose,
  onDelete,
}: HistoryDeleteDialogProps): React.ReactElement {
  return (
    <AlertDialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogContent data-testid="history-delete-dialog">
        <AlertDialogTitle>删除对话？</AlertDialogTitle>
        <AlertDialogDescription>删除后对话里的消息和运行记录无法恢复。</AlertDialogDescription>
        <AlertDialogCancel>取消</AlertDialogCancel>
        <AlertDialogAction
          className="bg-danger text-on-danger"
          onClick={(event) => {
            event.preventDefault();
            onClose();
            if (target !== null) onDelete(target.id, target.title);
          }}
        >
          删除
        </AlertDialogAction>
      </AlertDialogContent>
    </AlertDialog>
  );
}
