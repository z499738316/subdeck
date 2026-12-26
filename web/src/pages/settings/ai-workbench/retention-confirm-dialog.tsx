/**
 * 对话保留期缩短二次确认（批次 4，T21-02 定稿口径）：正文按实际清理范围——
 * 对话、运行记录、事件与未决提案。拆分自 retention-panel.tsx（批次 4 收尾）。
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

export interface RetentionConfirmDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** 待保存的天数（确认后提交）。 */
  days: number;
  onSave(target: number): void;
}

export function RetentionConfirmDialog({
  open,
  onOpenChange,
  days,
  onSave,
}: RetentionConfirmDialogProps): React.ReactElement {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="retention-confirm-dialog">
        <AlertDialogTitle>缩短保留期？</AlertDialogTitle>
        <AlertDialogDescription>
          超过新保留期的对话、运行记录、事件与未决提案会在下一轮清理时删除或取消。
        </AlertDialogDescription>
        <AlertDialogCancel>取消</AlertDialogCancel>
        <AlertDialogAction
          className="bg-danger text-on-danger"
          onClick={(event) => {
            event.preventDefault();
            onOpenChange(false);
            onSave(days);
          }}
        >
          保存并清理
        </AlertDialogAction>
      </AlertDialogContent>
    </AlertDialog>
  );
}
