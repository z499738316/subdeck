import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

/** 非 HTTPS 复制前二次确认：取消为初始焦点，取消不读取 token、不写剪贴板。 */
export function HostHttpConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '仍要复制',
  loading = false,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  loading?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="dialog-host-http-confirm">
        <div className="flex flex-col gap-1.5 pr-6">
          <AlertDialogTitle>当前连接不是 HTTPS</AlertDialogTitle>
          <AlertDialogDescription>
            {title}：{description}
          </AlertDialogDescription>
        </div>
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel asChild>
            <Button variant="secondary">取消</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant="primary"
              loading={loading}
              loadingLabel={confirmLabel}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
