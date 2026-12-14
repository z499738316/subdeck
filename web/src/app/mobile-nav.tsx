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
              'sd-pressable relative flex min-h-11 flex-1 flex-col items-center justify-center gap-1 text-[11px] leading-none text-muted',
              active && 'font-semibold text-accent',
            )}
          >
            <span
              className={cn(
                'grid h-[18px] w-8 place-items-center rounded-full',
                active && 'bg-accent-soft',
              )}
            >
              <Icon aria-hidden className="size-[22px]" />
            </span>
            <span className="truncate">{item.shortLabel}</span>
          </Link>
        );
      })}
    </nav>
  );
}
