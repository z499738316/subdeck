import * as React from 'react';
import { cn } from '@/lib/utils';

export function FilterChip({
  active,
  children,
  count,
  onClick,
  disabledReason,
  title,
  testId,
  buttonRef,
}: {
  active: boolean;
  children: React.ReactNode;
  count?: number | string;
  onClick: () => void;
  disabledReason?: string;
  /** 不禁用但需要鼠标提示时使用（如 MCP 加载中只显示标签）。 */
  title?: string;
  testId?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      disabled={Boolean(disabledReason)}
      title={disabledReason ?? title}
      aria-pressed={active}
      data-active={active || undefined}
      data-testid={testId}
      className={cn(
        'sd-pressable relative inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-sm border px-3 text-label transition-colors max-lg:min-h-10',
        active
          ? 'border-accent-border bg-accent-soft font-medium text-accent after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent'
          : 'border-border bg-surface text-muted hover:border-border-control hover:text-text',
        disabledReason && 'border-border text-dim',
      )}
    >
      {children}
      {count !== undefined ? (
        <span className="font-mono text-hint text-muted num">{count}</span>
      ) : null}
    </button>
  );
}
