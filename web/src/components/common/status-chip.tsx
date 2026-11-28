import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type StatusChipTone = 'neutral' | 'success' | 'warn' | 'danger' | 'info' | 'accent';

const CHIP_TONE: Record<StatusChipTone, string> = {
  neutral: 'var(--color-muted)',
  success: 'var(--color-success)',
  warn: 'var(--color-warn)',
  danger: 'var(--color-danger)',
  info: 'var(--color-info)',
  accent: 'var(--color-accent)',
};

/** 状态 chip：28 高、dot 6、soft 底 + 28% 边；文本必填（状态不只靠颜色）。 */
export function StatusChip({
  tone = 'neutral',
  children,
  className,
  testId = 'status-chip',
  title,
}: {
  tone?: StatusChipTone;
  children: ReactNode;
  className?: string;
  testId?: string;
  title?: string;
}) {
  return (
    <span
      data-testid={testId}
      title={title}
      className={cn('sd-status-chip', className)}
      style={{ '--chip-tone': CHIP_TONE[tone] } as CSSProperties}
    >
      <span aria-hidden className="sd-chip-dot" />
      <span className="truncate">{children}</span>
    </span>
  );
}
