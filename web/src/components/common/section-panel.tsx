import * as React from 'react';
import { cn } from '@/lib/utils';

export interface SectionPanelProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  title?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  tone?: 'default' | 'danger';
  dense?: boolean;
  bodyClassName?: string;
}

export function SectionPanel({
  title,
  meta,
  actions,
  tone = 'default',
  dense,
  children,
  className,
  bodyClassName,
  ...props
}: SectionPanelProps) {
  return (
    <section
      className={cn(
        'relative rounded-lg border border-border-soft bg-surface shadow-panel',
        tone === 'danger' && 'border-danger/50',
        className,
      )}
      {...props}
    >
      {tone === 'danger' ? (
        <span aria-hidden className="absolute inset-y-0 left-0 w-1 rounded-l-lg bg-danger" />
      ) : null}
      {title || meta || actions ? (
        <header
          className={cn(
            'flex min-h-[44px] flex-wrap items-center justify-between gap-2 border-b border-border-soft',
            dense ? 'px-3 py-2' : 'px-4 py-2.5',
            tone === 'danger' && 'pl-5',
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {title ? <h2 className="text-title-sm font-semibold text-text">{title}</h2> : null}
            {meta ? <div className="text-meta text-muted">{meta}</div> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn(dense ? 'p-3' : 'p-4', bodyClassName)}>{children}</div>
    </section>
  );
}
