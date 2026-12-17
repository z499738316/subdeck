import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface TruncationNoteProps {
  children: ReactNode;
  testId?: string;
  className?: string;
}

/** 统一截断提示（02-ui §2.3）：图标 + 文案，不只靠颜色；390 可换行。 */
export function TruncationNote({ children, testId, className }: TruncationNoteProps) {
  return (
    <span
      data-testid={testId}
      className={cn(
        'inline-flex min-w-0 items-start gap-1 text-meta text-warn [overflow-wrap:anywhere]',
        className,
      )}
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}
