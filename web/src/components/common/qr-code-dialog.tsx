/*
 * 链接二维码弹层：只读展示（不复制/不下载/不打印）、加载/成功/失败四态与焦点回归。
 * state 只保存矩阵与状态枚举/错误文案，完整链接不进入任何 props 之外的状态。
 */
import * as React from 'react';
import { Loader2 } from 'lucide-react';
import type { QrMatrix } from '@/lib/qr';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/pages/aggregates/ui-bits';
import { QrCodeSvg } from './qr-code-svg';

export type QrCodeDialogState =
  | { status: 'loading' }
  | { status: 'ready'; matrix: QrMatrix; protectedLink: boolean }
  | { status: 'error'; title: string; message: string; retryable: boolean };

export type LinkQrState = { status: 'idle' } | QrCodeDialogState;

function statusAnnouncement(state: LinkQrState): string {
  if (state.status === 'loading') return '正在生成二维码…';
  if (state.status === 'ready') return '二维码显示中，请使用手机扫码。';
  return '';
}

function QrLoadingFrame() {
  return (
    <div
      aria-busy="true"
      className="mx-auto flex aspect-square w-[min(240px,100%)] flex-col items-center justify-center gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2"
    >
      <Loader2 aria-hidden className="size-5 animate-spin text-muted" />
      <span aria-hidden className="text-meta text-muted">
        正在生成二维码…
      </span>
    </div>
  );
}

function QrReadyView({ matrix, objectLabel }: { matrix: QrMatrix; objectLabel: string }) {
  return (
    <>
      <div className="mx-auto rounded-sm border border-border-soft bg-surface-sunken p-2">
        <QrCodeSvg
          matrix={matrix}
          label={`订阅链接二维码：${objectLabel}`}
          testId="link-qr-code"
          className="aspect-square h-auto w-[min(240px,100%)]"
        />
      </div>
      <p className="text-center text-hint text-dim">用手机相机或客户端扫码打开。</p>
    </>
  );
}

function QrDialogBody({
  state,
  objectLabel,
  showWarning,
}: {
  state: LinkQrState;
  objectLabel: string;
  showWarning: boolean;
}) {
  return (
    <DialogBody className="flex flex-col gap-3">
      {showWarning ? (
        <Alert tone="warn" title="含访问密钥，请勿截图或分享">
          扫码即可读取完整链接，仅向自己的设备出示。
        </Alert>
      ) : null}
      {state.status === 'loading' ? <QrLoadingFrame /> : null}
      {state.status === 'ready' ? (
        <QrReadyView matrix={state.matrix} objectLabel={objectLabel} />
      ) : null}
      {state.status === 'error' ? (
        <Alert tone="danger" title={state.title}>
          {state.message}
        </Alert>
      ) : null}
      <p role="status" className="sr-only">
        {statusAnnouncement(state)}
      </p>
    </DialogBody>
  );
}

export interface QrCodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: LinkQrState;
  /** 仅对象名，用于二维码 aria-label。 */
  objectLabel: string;
  /** 对象说明行（不含 URL）。 */
  description: string;
  /** 预先判定的受保护模式（加载态也显示警告）。 */
  protectedMode: boolean;
  onRetry: () => void;
  returnFocusRef: React.RefObject<HTMLButtonElement | null>;
}

export function QrCodeDialog({
  open,
  onOpenChange,
  state,
  objectLabel,
  description,
  protectedMode,
  onRetry,
  returnFocusRef,
}: QrCodeDialogProps) {
  const showWarning = protectedMode || (state.status === 'ready' && state.protectedLink);
  const canRetry = state.status === 'error' && state.retryable;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        hideClose
        data-testid="dialog-link-qr"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocusRef.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>订阅链接二维码</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <QrDialogBody state={state} objectLabel={objectLabel} showWarning={showWarning} />
        <DialogFooter>
          {canRetry ? (
            <Button variant="primary" className="h-10 max-lg:h-11" onClick={onRetry}>
              重试
            </Button>
          ) : null}
          <Button
            variant="secondary"
            className="h-10 max-lg:h-11"
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
