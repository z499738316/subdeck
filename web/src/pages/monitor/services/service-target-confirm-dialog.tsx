import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/** 类型/目标变更确认：取消为初始焦点；确认后才提交（02-ui §6.13）。 */
export function ServiceTargetConfirmDialog({
  open,
  monitorName,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  monitorName: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="dialog-target-confirm" className="max-w-[480px]">
        <div className="flex flex-col gap-1">
          <AlertDialogTitle>修改类型或目标？</AlertDialogTitle>
          <AlertDialogDescription>
            监控 {monitorName}
            。确认后会清空该监控项的心跳与可用率，状态回到「待检测」，并立即探测一次；取消不保存。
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
              variant="primary"
              size="lg"
              onClick={onConfirm}
              data-testid="action-confirm-target-change"
            >
              确认修改
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
