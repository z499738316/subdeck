import * as React from 'react';
import { cn } from '@/lib/utils';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  primary?: React.ReactNode;
  secondary?: React.ReactNode;
  compact?: boolean;
  className?: string;
  testId?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  primary,
  secondary,
  compact,
  className,
  testId,
}: EmptyStateProps) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'flex flex-col items-center justify-center rounded-lg border border-dashed border-border-strong bg-surface text-center',
        compact ? 'gap-1 px-4 py-5' : 'gap-2 px-6 py-10',
        className,
      )}
    >
      {icon ? <div className="mb-1 text-dim">{icon}</div> : null}
      {compact ? (
        <h3 className="text-body font-semibold text-text-soft">{title}</h3>
      ) : (
        <h2 className="text-title font-semibold text-text">{title}</h2>
      )}
      {description ? (
        <div className={cn('max-w-[520px] text-muted', compact ? 'text-meta' : 'text-body')}>
          {description}
        </div>
      ) : null}
      {primary || secondary ? (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          {primary}
          {secondary}
        </div>
      ) : null}
    </div>
  );
}
