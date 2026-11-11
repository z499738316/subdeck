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
        'sd-scroll-x flex flex-wrap items-center gap-2 max-lg:flex-nowrap',
        sticky &&
          'sticky top-[calc(var(--layout-appbar)+env(safe-area-inset-top))] z-[var(--z-sticky)] border-b border-border-soft bg-bg/95 py-2 backdrop-blur-none lg:top-[var(--layout-appbar)]',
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
