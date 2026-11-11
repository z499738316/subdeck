import { NavLink } from 'react-router-dom';
import { AccountMenu } from './account-menu';
import { ThemeMenu } from './theme-menu';
import type { NAV_ITEMS } from './navigation';

export function DesktopTopBar({
  username,
  version,
  navItem,
  pageLabel,
}: {
  username: string;
  version: string;
  navItem: (typeof NAV_ITEMS)[number] | undefined;
  pageLabel: string;
}) {
  return (
    <div className="sticky top-0 z-[var(--z-appbar)] hidden h-[var(--layout-appbar)] items-center gap-3 border-b border-border bg-bg/95 px-[var(--layout-gutter-md)] backdrop-blur lg:flex xl:px-[var(--layout-gutter)]">
      <div className="min-w-0 truncate font-mono text-label text-muted">
        {navItem ? (
          <>
            <span className="text-accent">{navItem.index}</span>
            <span className="mx-1.5 text-dim">/</span>
            <span className="text-text-soft">{pageLabel}</span>
          </>
        ) : (
          pageLabel
        )}
      </div>
      <div className="ml-auto flex items-center gap-1">
        <span className="mr-1 font-mono text-meta text-dim">v{version || '—'}</span>
        <ThemeMenu compact />
        <AccountMenu username={username} compact />
      </div>
    </div>
  );
}

export function MobileTopBar({ pageLabel, username }: { pageLabel: string; username: string }) {
  return (
    <div className="fixed inset-x-0 top-0 z-[var(--z-appbar)] flex h-[calc(var(--layout-appbar)+env(safe-area-inset-top))] items-end border-b border-border bg-bg/95 pb-0 backdrop-blur lg:hidden">
      <div className="flex h-[var(--layout-appbar)] w-full items-center gap-2.5 px-4">
        <NavLink to="/" end aria-label="Sub-Deck 首页" className="flex items-center gap-2">
          <span
            aria-hidden
            className="grid size-6 grid-cols-3 items-end gap-[2px] rounded-xs border border-accent-border bg-accent-soft p-1"
          >
            <span className="h-1 w-full bg-accent" />
            <span className="h-3 w-full bg-accent" />
            <span className="h-2 w-full bg-accent" />
          </span>
          <span className="font-mono text-meta font-semibold tracking-label text-text">
            SUB-DECK
          </span>
        </NavLink>
        <span className="ml-1 truncate text-label text-muted">{pageLabel}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <ThemeMenu compact />
          <AccountMenu username={username} compact />
        </div>
      </div>
    </div>
  );
}
