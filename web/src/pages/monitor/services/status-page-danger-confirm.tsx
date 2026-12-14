import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { ConfirmAction } from './status-page-hooks';

export function StatusPageDangerConfirm({
  confirmAction,
  onOpenChange,
  onConfirm,
}: {
  confirmAction: ConfirmAction | null;
  onOpenChange: (action: ConfirmAction | null) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={confirmAction !== null}
      onOpenChange={(next) => (next ? null : onOpenChange(null))}
    >
      <AlertDialogContent data-testid="dialog-status-danger" className="max-w-[480px]">
        <div className="flex flex-col gap-1">
          <AlertDialogTitle>
            {confirmAction === 'reset' ? '重置状态页地址？' : '轮换访问 token？'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {confirmAction === 'reset'
              ? '重置后旧地址立即 404，无法恢复；新地址会重新生成。'
              : '轮换后已分享的链接立即失效，需要重新复制新地址。'}
          </AlertDialogDescription>
        </div>
        <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel asChild>
            <Button variant="secondary" size="lg">
              取消
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant="danger"
              size="lg"
              onClick={(event) => {
                event.preventDefault();
                onConfirm();
              }}
              data-testid="action-confirm-status-danger"
            >
              {confirmAction === 'reset' ? '重置地址' : '轮换 token'}
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
