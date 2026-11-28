import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex h-6 items-center gap-1 rounded-xs border px-1.5 py-0.5 font-mono text-hint uppercase tracking-label whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: 'border-border-strong bg-surface-sunken text-muted',
        accent: 'border-accent-border bg-accent-soft text-accent',
        success: 'border-success bg-success-soft text-success',
        warn: 'border-warn bg-warn-soft text-warn',
        danger: 'border-danger bg-danger-soft text-danger',
        info: 'border-info bg-info-soft text-info',
      },
      outlined: { true: 'bg-transparent', false: '' },
    },
    defaultVariants: { tone: 'neutral', outlined: false },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, outlined, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone, outlined }), className)} {...props} />;
}
