import { NavLink } from 'react-router-dom';
import { AccountMenu } from './account-menu';
import { ShellNav, type ShellCounts } from './shell-nav';
import { ThemeMenu } from './theme-menu';

export function ShellSidebar({
  counts,
  username,
  version,
}: {
  counts: ShellCounts;
  username: string;
  version: string;
}) {
  return (
    <aside className="fixed inset-y-0 left-0 z-[var(--z-sidebar)] hidden w-[var(--layout-rail)] flex-col border-r border-border-soft bg-surface-sunken lg:flex xl:w-[var(--layout-sidebar)]">
      <NavLink
        to="/"
        end
        className="flex h-[var(--layout-appbar)] shrink-0 items-center gap-2.5 border-b border-border-soft px-3 xl:px-4"
        aria-label="订阅控制台 Sub-Deck 首页"
      >
        <span
          aria-hidden
          className="grid size-7 shrink-0 grid-cols-3 items-end gap-[3px] rounded-sm border border-accent-border bg-accent-soft p-1"
        >
          <span className="h-1.5 w-full bg-accent" />
          <span className="h-3.5 w-full bg-accent" />
          <span className="h-2.5 w-full bg-accent" />
        </span>
        <span className="min-w-0 max-xl:hidden">
          <span className="block text-sm font-semibold text-text">订阅控制台</span>
          <span className="block font-mono text-[10px] tracking-label text-muted">Sub-Deck</span>
        </span>
      </NavLink>

      <ShellNav counts={counts} />

      <div className="mt-auto border-t border-border-soft p-3">
        <div className="mb-2 font-mono text-meta text-dim max-xl:hidden">v{version || '—'}</div>
        <div className="flex items-center justify-between gap-1 max-xl:flex-col">
          <ThemeMenu compact={false} />
          <AccountMenu username={username} />
        </div>
      </div>
    </aside>
  );
}
