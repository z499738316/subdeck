import { Link, useLocation } from 'react-router-dom';
import { NAV_ITEMS, currentNavKey } from './navigation';
import { cn } from '@/lib/utils';

export function MobileNav() {
  const { pathname } = useLocation();
  const currentKey = currentNavKey(pathname);
  return (
    <nav
      aria-label="移动主导航"
      className="fixed inset-x-0 bottom-0 z-[var(--z-sidebar)] flex h-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))] items-stretch border-t border-border-soft bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = item.key === currentKey;
        return (
          <Link
            key={item.key}
            to={item.to}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'sd-pressable relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px] leading-none text-muted',
              active && 'font-semibold text-accent',
            )}
          >
            {active ? (
              <span aria-hidden className="absolute inset-x-3 top-0 h-0.5 bg-accent" />
            ) : null}
            <Icon aria-hidden className="size-5" />
            <span>{item.shortLabel}</span>
          </Link>
        );
      })}
    </nav>
  );
}
