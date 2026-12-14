import * as React from 'react';
import type { MetricsRange } from '../monitor-types';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HistoryRange } from './history-range';

export type HistoryState = 'loading' | 'error' | 'disabled' | 'empty' | 'ready';

/**
 * 历史对话框骨架：标题、范围工具栏、唯一滚动 body、未启用时的关闭按钮落焦。
 * 主机/服务对话框只提供标题、状态与内容，避免重复 60 行以上的 JSX。
 */
function HistoryFrameHeader({ title, description }: { title: string; description: string }) {
  return (
    <DialogHeader>
      <DialogTitle title={title} className="break-words">
        {title}
      </DialogTitle>
      <DialogDescription className="sr-only">{description}</DialogDescription>
    </DialogHeader>
  );
}

// 无 DialogTrigger 时手动记录触发元素：打开时记住焦点，关闭后回焦（02-ui §7）。
function useHistoryDialogFocus(
  open: boolean,
  state: HistoryState,
  closeRef: React.RefObject<HTMLButtonElement | null>,
  activeChipRef: React.RefObject<HTMLButtonElement | null>,
) {
  const triggerRef = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    if (!open) triggerRef.current?.focus();
  }, [open]);
  React.useEffect(() => {
    if (state === 'disabled') closeRef.current?.focus();
  }, [state, closeRef]);
  return (event: Event) => {
    triggerRef.current = document.activeElement as HTMLElement | null;
    event.preventDefault();
    activeChipRef.current?.focus();
  };
}

export function HistoryDialogFrame({
  open,
  onOpenChange,
  testId,
  range,
  state,
  enabled,
  lagSeconds,
  title,
  description,
  activeChipRef,
  onRangeChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testId: string;
  range: MetricsRange;
  state: HistoryState;
  enabled: boolean | undefined;
  /** 服务端生效的延迟秒数；缺字段时由 HistoryRange 回退 10。 */
  lagSeconds?: number;
  title: string;
  description: string;
  activeChipRef: React.RefObject<HTMLButtonElement | null>;
  onRangeChange: (next: MetricsRange) => void;
  children: React.ReactNode;
}) {
  const closeRef = React.useRef<HTMLButtonElement>(null);
  const onOpenAutoFocus = useHistoryDialogFocus(open, state, closeRef, activeChipRef);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="xl"
        data-testid={testId}
        data-range={range}
        data-state={state}
        data-enabled={enabled === undefined ? undefined : String(enabled)}
        closeRef={closeRef}
        onOpenAutoFocus={onOpenAutoFocus}
      >
        <HistoryFrameHeader title={title} description={description} />
        {state === 'disabled' ? null : (
          <div className="border-b border-border-soft px-6 py-3 max-md:px-4 max-md:py-2">
            <HistoryRange
              range={range}
              onChange={onRangeChange}
              showLagNote={Boolean(enabled)}
              lagSeconds={lagSeconds}
              activeRef={activeChipRef}
            />
          </div>
        )}
        <DialogBody className="px-6 py-6 max-md:px-4 max-md:py-4">{children}</DialogBody>
      </DialogContent>
    </Dialog>
  );
}
