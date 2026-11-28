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
        'sd-panel mx-auto flex w-full flex-col items-center justify-center text-center',
        compact ? 'max-w-[420px] gap-1 px-4 py-5' : 'max-w-[560px] gap-3 px-8 py-12',
        className,
      )}
    >
      {icon ? (
        compact ? (
          <div className="mb-1 text-dim">{icon}</div>
        ) : (
          <div
            aria-hidden
            className="mb-2 flex size-14 items-center justify-center rounded-md border border-border-soft bg-surface-sunken text-dim [&_svg]:size-7"
          >
            {icon}
          </div>
        )
      ) : null}
      <h3
        className={cn('font-semibold', compact ? 'text-body text-text-soft' : 'text-xl text-text')}
      >
        {title}
      </h3>
      {description ? (
        <div className={cn('text-muted', compact ? 'text-meta' : 'max-w-[460px] text-body')}>
          {description}
        </div>
      ) : null}
      {primary || secondary ? (
        <div
          className={cn(
            'flex flex-wrap items-center justify-center gap-2',
            compact ? 'mt-2' : 'mt-3',
          )}
        >
          {primary}
          {secondary}
        </div>
      ) : null}
    </div>
  );
}
