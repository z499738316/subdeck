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

/* 与列表 5/4/3 节奏一致：3 栅走紧凑高度，5/4 栅走标准高度，加载不跳版。 */
const CARD_SPANS = [
  'xl:col-span-5 xl:h-[214px]',
  'xl:col-span-4 xl:h-[214px]',
  'xl:col-span-3 xl:h-[184px]',
  'xl:col-span-3 xl:h-[184px]',
  'xl:col-span-5 xl:h-[214px]',
  'xl:col-span-4 xl:h-[214px]',
];

function renderCardSkeleton(rows: number) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-12">
      {Array.from({ length: Math.max(1, rows) }).map((_, index) => (
        <div
          key={index}
          className={cn(
            'flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4',
            CARD_SPANS[index % CARD_SPANS.length],
          )}
        >
          <Bar className="h-4 w-1/2" />
          <Bar className="h-3 w-full" />
          <Bar className="h-3 w-2/3" />
          <Bar className="h-6 w-24" />
        </div>
      ))}
    </div>
  );
}

function renderTableSkeleton(rows: number) {
  return (
    <div className="overflow-hidden rounded-md border border-border-soft">
      <div className="h-9 border-b border-border-soft bg-surface-sunken" />
      {Array.from({ length: Math.max(1, rows) }).map((_, index) => (
        <div
          key={index}
          className="flex gap-3 border-b border-border-soft px-3 py-3 last:border-b-0"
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
    <div className="flex flex-col gap-4">
      {Array.from({ length: Math.max(1, rows) }).map((_, index) => (
        <div key={index} className="flex flex-col gap-1.5">
          <Bar className="h-3 w-24" />
          <Bar className="h-9 w-full" />
        </div>
      ))}
    </div>
  );
}

function renderChartSkeleton() {
  return (
    <div className="flex h-40 items-end gap-2 rounded-md border border-border-soft bg-surface p-4">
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
