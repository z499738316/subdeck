import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

export interface PageTabItem {
  key: string;
  label: string;
  to: string;
  count?: number | string;
  icon?: LucideIcon;
  testId?: string;
}

/**
 * 路由类型页签（02-ui §4.5）：语义是导航（nav + aria-current），不是 tablist。
 * 44 高、项 40、图标 18、计数 chip；390 横向滚动。
 */
export function PageTabs({
  items,
  activeKey,
  ariaLabel,
  className,
}: {
  items: PageTabItem[];
  activeKey: string;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <nav aria-label={ariaLabel} data-testid="page-tabs" className={cn('sd-page-tabs', className)}>
      {items.map((item) => {
        const active = item.key === activeKey;
        const Icon = item.icon;
        return (
          <Link
            key={item.key}
            to={item.to}
            aria-current={active ? 'page' : undefined}
            data-testid={item.testId}
            className={cn(
              'sd-pressable relative inline-flex h-10 shrink-0 items-center gap-1.5 rounded-sm px-3 text-label transition-colors',
              active
                ? 'bg-accent-soft font-medium text-accent'
                : 'text-muted hover:bg-surface-hover hover:text-text',
            )}
          >
            {active ? (
              <span
                aria-hidden
                className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent"
              />
            ) : null}
            {Icon ? <Icon aria-hidden className="size-[18px] shrink-0" /> : null}
            <span>{item.label}</span>
            {item.count !== undefined ? (
              <span className="font-mono text-hint text-muted num">{item.count}</span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
