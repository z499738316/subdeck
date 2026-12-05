import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { HostItem } from '../monitor-types';
import { formatHostDateTime } from './hosts-model';

/** 轮换 token：取消为初始焦点；确认 loading；成功后由调用方打开接入信息。 */
export function HostRotateDialog({
  host,
  open,
  loading,
  error,
  onOpenChange,
  onConfirm,
}: {
  host: HostItem | null;
  open: boolean;
  loading: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="dialog-host-rotate">
        <div className="flex flex-col gap-1.5 pr-6">
          <AlertDialogTitle>轮换 token</AlertDialogTitle>
          <AlertDialogDescription>
            主机 {host?.name ?? '—'}。旧 token
            立即失效；一次性短命令、安装脚本与离线包同时失效；安装过采集器的主机需重新执行安装命令，未重装前约
            2 分钟内转为离线。
          </AlertDialogDescription>
        </div>
        <p className="text-meta text-dim">
          上次轮换 {host?.lastRotatedAt ? formatHostDateTime(host.lastRotatedAt) : '从未轮换'}
        </p>
        {error ? (
          <p role="alert" className="text-meta text-danger">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel asChild>
            <Button variant="secondary" data-testid="host-rotate-cancel">
              取消
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant="danger"
              data-testid="host-rotate-confirm"
              loading={loading}
              loadingLabel="轮换 token"
              onClick={(event) => {
                // 失败时保留确认框展示错误；成功由调用方关闭。
                event.preventDefault();
                onConfirm();
              }}
            >
              轮换 token
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
