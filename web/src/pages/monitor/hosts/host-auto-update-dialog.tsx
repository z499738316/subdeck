import { useRef } from 'react';
import type { RefObject } from 'react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

/**
 * 开启自动升级的风险正文（02-ui §1.5）：远程二进制替换（root）、HTTPS 同源、
 * SHA-256/Ed25519、失败保留旧版、Subdeck 被控、不提供远程命令；不得弱化。
 */
export const HOST_AUTO_UPDATE_RISK =
  '开启后，Subdeck 会在该主机后台下载并替换采集器二进制（以 root 权限运行），无需重新执行安装命令；' +
  '只接受 HTTPS 同源、版本更高、SHA-256 与 Ed25519 签名校验通过的官方产物，失败保留旧版本。' +
  'Subdeck 被控制时，攻击者可向开启自动升级的主机推送经签名的官方版本；不提供远程命令或任意脚本执行。';

function AutoUpdateDialogActions({
  loading,
  cancelRef,
  onConfirm,
}: {
  loading: boolean;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onConfirm: () => void;
}) {
  return (
    <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        <Button ref={cancelRef} data-testid="host-auto-update-cancel" variant="secondary">
          取消
        </Button>
      </AlertDialogCancel>
      <Button
        data-testid="host-auto-update-confirm"
        variant="primary"
        loading={loading}
        loadingLabel="开启自动升级"
        disabled={loading}
        onClick={onConfirm}
      >
        开启自动升级
      </Button>
    </div>
  );
}

/** 开启确认框：取消为初始焦点，Esc/取消不提交；确认中 loading 防重复，失败保留原因。 */
export function HostAutoUpdateConfirmDialog({
  open,
  hostName,
  loading = false,
  error = null,
  returnFocusRef,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  /** 主机名；缺失时用「该主机」，不展示 ID/IP。 */
  hostName?: string;
  loading?: boolean;
  error?: string | null;
  /** 关闭后回焦触发开关（接入信息面板或编辑表单）。 */
  returnFocusRef?: RefObject<HTMLElement | null>;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const name = hostName?.trim() || '该主机';
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        data-testid="dialog-host-auto-update"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!returnFocusRef?.current) return;
          event.preventDefault();
          returnFocusRef.current.focus();
        }}
      >
        <div className="flex flex-col gap-1.5 pr-6">
          <AlertDialogTitle>开启自动升级？</AlertDialogTitle>
          <AlertDialogDescription>
            主机 {name}。{HOST_AUTO_UPDATE_RISK}
          </AlertDialogDescription>
        </div>
        {error ? (
          <p
            data-testid="host-auto-update-confirm-error"
            role="alert"
            className="text-meta text-danger"
          >
            开启失败：{error}
          </p>
        ) : null}
        <AutoUpdateDialogActions loading={loading} cancelRef={cancelRef} onConfirm={onConfirm} />
      </AlertDialogContent>
    </AlertDialog>
  );
}
