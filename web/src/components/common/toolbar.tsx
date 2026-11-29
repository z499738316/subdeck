import * as React from 'react';
import { cn } from '@/lib/utils';

export function Toolbar({
  children,
  sticky,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { sticky?: boolean }) {
  return (
    <div
      role="toolbar"
      className={cn(
        'sd-scroll-x flex flex-wrap items-center gap-3 max-lg:flex-nowrap',
        sticky &&
          'sticky top-[var(--layout-sticky-top)] z-[var(--z-sticky)] border-b border-border-soft bg-surface py-2',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function ToolbarSpacer() {
  return <div className="flex-1" />;
}
