import { useRef } from 'react';
import type { RefObject } from 'react';
import { Terminal } from 'lucide-react';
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
import type { HostShortFailure } from './use-host-copy-actions';

function ShortErrorBody({
  failure,
  retrying,
}: {
  failure: HostShortFailure | null;
  retrying: boolean;
}) {
  return (
    <DialogBody className="flex flex-col gap-3">
      <p
        role="alert"
        data-testid="host-copy-short-error-reason"
        className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
      >
        {failure?.message ?? ''}
      </p>
      {retrying ? (
        <p className="text-hint text-dim">重试中关闭对话框会放弃本次生成；不会写入剪贴板。</p>
      ) : (
        <>
          <p data-testid="host-copy-short-error-hint" className="text-hint text-dim">
            执行报 404
            时，链接可能已被打开或重新生成；请重新生成后直接到终端执行，勿在聊天或浏览器预览。
          </p>
          <p className="text-hint text-dim">
            重试会生成新的短命令；30 分钟内有效，仅能成功打开一次；重新生成会立即作废旧链接。
          </p>
        </>
      )}
    </DialogBody>
  );
}

function ShortErrorFooter({
  retryRef,
  retrying,
  onRetry,
  onCopyFull,
  onOpenChange,
}: {
  retryRef: RefObject<HTMLButtonElement | null>;
  retrying: boolean;
  onRetry: () => void;
  onCopyFull: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <DialogFooter>
      <Button
        variant="secondary"
        data-testid="host-copy-short-cancel"
        onClick={() => onOpenChange(false)}
      >
        取消
      </Button>
      <Button
        variant="secondary"
        data-testid="host-copy-short-full"
        disabled={retrying}
        onClick={onCopyFull}
      >
        <Terminal aria-hidden className="size-3.5" />
        复制完整命令
      </Button>
      <Button
        ref={retryRef}
        variant="primary"
        data-testid="host-copy-short-retry"
        loading={retrying}
        loadingLabel="生成中"
        onClick={onRetry}
      >
        重试生成
      </Button>
    </DialogFooter>
  );
}

/**
 * 短命令生成失败对话框：只承载生成失败；重试=重新生成+复制，
 * 复制完整命令需显式点击（不自动降级），取消不读取命令、不写剪贴板。
 */
export function HostCopyShortErrorDialog({
  failure,
  retrying,
  onRetry,
  onCopyFull,
  onOpenChange,
}: {
  failure: HostShortFailure | null;
  retrying: boolean;
  onRetry: () => void;
  onCopyFull: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const retryRef = useRef<HTMLButtonElement>(null);
  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault();
    retryRef.current?.focus();
  };
  return (
    <Dialog open={Boolean(failure)} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        data-testid="dialog-host-copy-short-error"
        data-state={retrying ? 'retrying' : 'open'}
        onOpenAutoFocus={handleOpenAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>复制短命令失败</DialogTitle>
          <DialogDescription>
            {failure?.host.name ?? ''} · 未写入剪贴板，也不会自动复制完整安装命令。
          </DialogDescription>
        </DialogHeader>
        <ShortErrorBody failure={failure} retrying={retrying} />
        <ShortErrorFooter
          retryRef={retryRef}
          retrying={retrying}
          onRetry={onRetry}
          onCopyFull={onCopyFull}
          onOpenChange={onOpenChange}
        />
      </DialogContent>
    </Dialog>
  );
}
