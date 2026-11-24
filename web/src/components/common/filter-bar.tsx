import * as React from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export interface FilterBarProps {
  children: React.ReactNode;
  activeCount?: number;
  onClear?: () => void;
  mobileSheet?: boolean;
  className?: string;
}

function renderMobileFilterTrigger({
  activeCount,
  onClear,
  onOpen,
}: {
  activeCount: number;
  onClear?: () => void;
  onOpen: () => void;
}) {
  return (
    <div className="flex items-center gap-2 lg:hidden">
      <Button variant="secondary" size="sm" onClick={onOpen}>
        <SlidersHorizontal aria-hidden className="size-3.5" />
        筛选{activeCount ? `（${activeCount}）` : ''}
      </Button>
      {activeCount > 0 && onClear ? (
        <Button variant="ghost" size="sm" onClick={onClear}>
          清除
        </Button>
      ) : null}
    </div>
  );
}

function renderMobileFilterSheet({
  open,
  onOpenChange,
  activeCount,
  onClear,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeCount: number;
  onClear?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        className="max-lg:inset-x-0 max-lg:top-auto max-lg:bottom-0 max-lg:h-auto max-lg:max-h-[85dvh] max-lg:translate-y-0 max-lg:rounded-t-lg max-lg:rounded-b-none"
      >
        <DialogHeader>
          <DialogTitle>筛选</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">{children}</DialogBody>
        <div className="flex gap-2 border-t border-border-soft p-3">
          {onClear ? (
            <Button
              variant="secondary"
              className="flex-1"
              onClick={onClear}
              disabled={!activeCount}
            >
              <X aria-hidden className="size-3.5" />
              清除
            </Button>
          ) : null}
          <Button className="flex-1" onClick={() => onOpenChange(false)}>
            完成
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function FilterBar({
  children,
  activeCount = 0,
  onClear,
  mobileSheet = true,
  className,
}: FilterBarProps) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <div className={cn('hidden flex-wrap items-center gap-2 lg:flex', className)}>
        {children}
        {activeCount > 0 && onClear ? (
          <Button variant="ghost" size="sm" onClick={onClear}>
            清除筛选（{activeCount}）
          </Button>
        ) : null}
      </div>
      {mobileSheet
        ? renderMobileFilterTrigger({ activeCount, onClear, onOpen: () => setOpen(true) })
        : null}
      {mobileSheet
        ? renderMobileFilterSheet({
            open,
            onOpenChange: setOpen,
            activeCount,
            onClear,
            children,
          })
        : null}
    </>
  );
}

export function FilterChip({
  active,
  children,
  count,
  onClick,
  disabledReason,
  title,
  testId,
}: {
  active: boolean;
  children: React.ReactNode;
  count?: number | string;
  onClick: () => void;
  disabledReason?: string;
  /** 不禁用但需要鼠标提示时使用（如 MCP 加载中只显示标签）。 */
  title?: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={Boolean(disabledReason)}
      title={disabledReason ?? title}
      aria-pressed={active}
      data-active={active || undefined}
      data-testid={testId}
      className={cn(
        'sd-pressable relative inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-label transition-colors max-lg:min-h-10',
        active
          ? 'border-accent-border bg-accent-soft text-text after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent'
          : 'border-border bg-surface text-muted hover:border-border-control hover:text-text',
        disabledReason && 'border-border text-dim',
      )}
    >
      {children}
      {count !== undefined ? (
        <span className="font-mono text-meta text-muted num">{count}</span>
      ) : null}
    </button>
  );
}
