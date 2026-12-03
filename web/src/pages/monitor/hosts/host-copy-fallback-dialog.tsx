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

function FallbackContent({
  areaRef,
  value,
  retrying,
  onRetry,
  onOpenChange,
}: {
  areaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  retrying: boolean;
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
          onFocus={selectArea}
          aria-label="待复制内容"
          className="font-mono text-code"
        />
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={() => areaRef.current?.select()}>
          全选
        </Button>
        <Button variant="secondary" loading={retrying} loadingLabel="重试复制" onClick={onRetry}>
          重试复制
        </Button>
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      </DialogFooter>
    </>
  );
}

/** 复制失败手动面板：只读 Textarea 自动全选；内容关闭即清。 */
export function HostCopyFallbackDialog({
  open,
  value,
  retrying = false,
  onOpenChange,
  onRetry,
}: {
  open: boolean;
  value: string;
  retrying?: boolean;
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
        onOpenAutoFocus={handleOpenAutoFocus}
      >
        <FallbackContent
          areaRef={areaRef}
          value={value}
          retrying={retrying}
          onRetry={onRetry}
          onOpenChange={onOpenChange}
        />
      </DialogContent>
    </Dialog>
  );
}
