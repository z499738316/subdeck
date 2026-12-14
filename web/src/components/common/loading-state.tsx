import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

export interface LoadingStateProps {
  variant?: 'card' | 'table' | 'form' | 'chart' | 'line';
  rows?: number;
  className?: string;
  label?: string;
}

function Bar({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <div style={style} className={cn('sd-skeleton rounded-xs bg-surface-active', className)} />
  );
}

function renderCardSkeleton(rows: number) {
  return (
    <div className="grid grid-cols-1 gap-[var(--sd-card-gap)] md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: Math.max(1, rows) }).map((_, index) => (
        <div
          key={index}
          className="flex min-h-[var(--sd-card-min-h)] flex-col gap-2 rounded-md border border-border-soft bg-surface p-[var(--sd-card-pad)]"
        >
          <Bar className="h-4 w-1/2" />
          <Bar className="h-3 w-full" />
          <Bar className="h-3 w-2/3" />
          <Bar className="mt-auto h-6 w-24" />
        </div>
      ))}
    </div>
  );
}

function renderTableSkeleton(rows: number) {
  return (
    <div className="overflow-hidden rounded-lg border border-border-soft">
      <div className="h-12 border-b border-border-soft bg-surface-sunken" />
      {Array.from({ length: Math.max(1, rows) }).map((_, index) => (
        <div
          key={index}
          className="flex h-12 items-center gap-3 border-b border-border-soft px-4 last:border-b-0"
        >
          <Bar className="h-4 w-1/4" />
          <Bar className="h-4 w-1/5" />
          <Bar className="h-4 w-1/3" />
        </div>
      ))}
    </div>
  );
}

function renderFormSkeleton(rows: number) {
  return (
    <div className="flex flex-col gap-6">
      {Array.from({ length: Math.max(1, rows) }).map((_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <Bar className="h-3 w-24" />
          <Bar className="h-9 w-full max-lg:h-11" />
        </div>
      ))}
    </div>
  );
}

function renderChartSkeleton() {
  return (
    <div className="sd-panel flex h-[300px] items-end gap-2 p-6 max-md:h-[220px] max-md:p-4">
      {Array.from({ length: 12 }).map((_, index) => (
        <Bar key={index} className="flex-1" style={{ height: `${20 + ((index * 37) % 70)}%` }} />
      ))}
    </div>
  );
}

export function LoadingState({
  variant = 'card',
  rows = 5,
  className,
  label = '正在加载',
}: LoadingStateProps) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={cn('w-full', className)}>
      <span className="sr-only">{label}</span>
      {variant === 'line' ? <Bar className="h-4 w-40" /> : null}
      {variant === 'card' ? renderCardSkeleton(rows) : null}
      {variant === 'table' ? renderTableSkeleton(rows) : null}
      {variant === 'form' ? renderFormSkeleton(rows) : null}
      {variant === 'chart' ? renderChartSkeleton() : null}
    </div>
  );
}
