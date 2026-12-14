import * as React from 'react';
import { cn } from '@/lib/utils';

export interface SectionPanelProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  title?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  tone?: 'default' | 'danger';
  dense?: boolean;
  /** 容器圆角：默认 lg(18)；AI 页使用 md(14)，其他页面输出不变。 */
  radius?: 'md' | 'lg';
  bodyClassName?: string;
}

export function SectionPanel({
  title,
  meta,
  actions,
  tone = 'default',
  dense,
  radius = 'lg',
  children,
  className,
  bodyClassName,
  ...props
}: SectionPanelProps) {
  const rounded = radius === 'md' ? 'rounded-md' : 'rounded-lg';
  return (
    <section
      className={cn(
        'sd-panel relative',
        rounded,
        tone === 'danger' && 'border-danger/50',
        className,
      )}
      {...props}
    >
      {tone === 'danger' ? (
        <span
          aria-hidden
          className={cn(
            'absolute inset-y-0 left-0 w-1 bg-danger',
            radius === 'md' ? 'rounded-l-md' : 'rounded-l-lg',
          )}
        />
      ) : null}
      {title || meta || actions ? (
        <header
          className={cn(
            'flex min-h-16 flex-wrap items-center justify-between gap-2 border-b border-border-soft px-6 max-md:min-h-14',
            dense && 'min-h-[52px] px-4',
            tone === 'danger' ? 'bg-danger-soft pl-7' : 'sd-panel-header',
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {title ? <h2 className="text-title font-semibold text-text">{title}</h2> : null}
            {meta ? <div className="text-meta text-muted">{meta}</div> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn('p-6 max-md:p-4', dense && 'p-4', bodyClassName)}>{children}</div>
    </section>
  );
}
