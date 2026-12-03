import { useRef } from 'react';
import type { FocusEvent, RefObject } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';

function ShortManualHints() {
  return (
    <>
      <p className="text-hint text-dim">「重试复制」只复制同一条命令，不生成新链接。</p>
      <p className="text-hint text-dim">关闭后再次点击复制图标会生成新链接，旧链接失效。</p>
      <p className="text-hint text-dim">
        链接是一次性凭据，勿分享、勿在聊天或浏览器预览；复制后直接到终端执行，重新生成会立即作废旧链接。
      </p>
    </>
  );
}

function FallbackFooter({
  areaRef,
  retrying,
  onRetry,
  onOpenChange,
}: {
  areaRef: RefObject<HTMLTextAreaElement | null>;
  retrying: boolean;
  onRetry: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <DialogFooter>
      <Button
        variant="secondary"
        data-testid="host-copy-fallback-select"
        onClick={() => areaRef.current?.select()}
      >
        全选
      </Button>
      <Button
        variant="secondary"
        data-testid="host-copy-fallback-retry"
        loading={retrying}
        loadingLabel="重试复制"
        onClick={onRetry}
      >
        重试复制
      </Button>
      <Button
        variant="primary"
        data-testid="host-copy-fallback-close"
        onClick={() => onOpenChange(false)}
      >
        关闭
      </Button>
    </DialogFooter>
  );
}

function FallbackContent({
  areaRef,
  value,
  retrying,
  source,
  onRetry,
  onOpenChange,
}: {
  areaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  retrying: boolean;
  source: 'short' | 'full';
  onRetry: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const selectArea = (event: FocusEvent<HTMLTextAreaElement>) => event.currentTarget.select();
  return (
    <>
      <DialogHeader>
        <DialogTitle>复制失败，请手动复制</DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <p role="alert" className="text-meta text-danger">
          浏览器拒绝了剪贴板写入，请手动选择并复制。
        </p>
        <Textarea
          ref={areaRef}
          readOnly
          rows={4}
          value={value}
          data-private
          data-testid={source === 'short' ? 'host-copy-short-manual-value' : undefined}
          onFocus={selectArea}
          aria-label="待复制内容"
          className="font-mono text-code"
        />
        {source === 'short' ? <ShortManualHints /> : null}
      </DialogBody>
      <FallbackFooter
        areaRef={areaRef}
        retrying={retrying}
        onRetry={onRetry}
        onOpenChange={onOpenChange}
      />
    </>
  );
}

/** 复制失败手动面板：只读 Textarea 自动全选；短命令与完整命令共用，关闭即清。 */
export function HostCopyFallbackDialog({
  open,
  value,
  retrying = false,
  source = 'full',
  onOpenChange,
  onRetry,
}: {
  open: boolean;
  value: string;
  retrying?: boolean;
  source?: 'short' | 'full';
  onOpenChange: (open: boolean) => void;
  onRetry: () => void;
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault();
    areaRef.current?.focus();
    areaRef.current?.select();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        data-testid="dialog-host-copy-fallback"
        data-source={source}
        onOpenAutoFocus={handleOpenAutoFocus}
      >
        <FallbackContent
          areaRef={areaRef}
          value={value}
          retrying={retrying}
          source={source}
          onRetry={onRetry}
          onOpenChange={onOpenChange}
        />
      </DialogContent>
    </Dialog>
  );
}
