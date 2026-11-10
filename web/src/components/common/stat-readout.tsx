import * as React from 'react';
import { cn } from '@/lib/utils';

export interface StatReadoutProps {
  label: string;
  value: React.ReactNode;
  unit?: string;
  hint?: React.ReactNode;
  tone?: 'default' | 'accent' | 'success' | 'warn' | 'danger';
  className?: string;
}

export function StatReadout({
  label,
  value,
  unit,
  hint,
  tone = 'default',
  className,
}: StatReadoutProps) {
  return (
    <div className={cn('min-w-0', className)}>
      <div className="eyebrow">{label}</div>
      <div
        className={cn(
          'mt-1 flex items-baseline gap-1 font-mono text-title font-semibold tabular-nums',
          tone === 'accent' && 'text-accent',
          tone === 'success' && 'text-success',
          tone === 'warn' && 'text-warn',
          tone === 'danger' && 'text-danger',
        )}
      >
        <span className="truncate">{value}</span>
        {unit ? <span className="text-meta font-normal text-muted">{unit}</span> : null}
      </div>
      {hint ? <div className="mt-0.5 text-meta text-muted">{hint}</div> : null}
    </div>
  );
}
