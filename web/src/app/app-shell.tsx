import { useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useAggregates, useMe, useResources } from '@/hooks/use-data';
import { cn } from '@/lib/utils';
import { BootSplash } from './boot-splash';
import { MobileNav } from './mobile-nav';
import { NAV_ITEMS, currentNavKey, currentPageLabel } from './navigation';
import { RouteEffects } from './route-effects';
import { ShellFooter } from './shell-footer';
import { ShellSidebar } from './shell-sidebar';
import { DesktopTopBar, MobileTopBar } from './shell-topbars';

export function AppShell() {
  const me = useMe();
  const resources = useResources();
  const aggregates = useAggregates();
  const location = useLocation();
  const mainRef = useRef<HTMLElement | null>(null);

  if (me.isPending) return <BootSplash />;

  const counts = {
    resources:
      resources.isPending || resources.isError ? '—' : String(resources.data?.items.length ?? '—'),
    aggregates:
      aggregates.isPending || aggregates.isError
        ? '—'
        : String(aggregates.data?.items.length ?? '—'),
    resourcesFailed: resources.isError,
    aggregatesFailed: aggregates.isError,
  };
  const navItem = NAV_ITEMS.find((item) => item.key === currentNavKey(location.pathname));
  const pageLabel = currentPageLabel(location.pathname);
  const isEditor = location.pathname.startsWith('/r/') || location.pathname.startsWith('/profile/');

  return (
    <div className="min-h-dvh bg-bg lg:pl-[var(--layout-rail)] xl:pl-[var(--layout-sidebar)]">
      <RouteEffects mainRef={mainRef} />
      <DesktopTopBar
        username={me.data?.username ?? ''}
        version={me.data?.version ?? ''}
        navItem={navItem}
        pageLabel={pageLabel}
      />
      <MobileTopBar pageLabel={pageLabel} username={me.data?.username ?? ''} />
      <ShellSidebar
        counts={counts}
        username={me.data?.username ?? ''}
        version={me.data?.version ?? ''}
      />
      <div className="flex min-h-dvh flex-col pt-[calc(52px+env(safe-area-inset-top))] lg:pt-0">
        <main
          ref={mainRef}
          id="main-content"
          tabIndex={-1}
          className="flex flex-1 flex-col pb-[calc(60px+env(safe-area-inset-bottom)+16px)] outline-none lg:pb-0"
        >
          <div
            className={cn(
              'mx-auto flex w-full flex-1 flex-col px-[var(--layout-gutter-sm)] pt-4 md:px-[var(--layout-gutter-md)] lg:pt-5 xl:px-[var(--layout-gutter)]',
              isEditor ? 'max-w-[var(--layout-editor-max)]' : 'max-w-[var(--layout-content-max)]',
            )}
          >
            <div className="flex-1">
              <Outlet />
            </div>
            <ShellFooter
              icpNumber={me.data?.icpNumber ?? ''}
              policeNumber={me.data?.policeNumber ?? ''}
            />
          </div>
        </main>
      </div>
      <MobileNav />
    </div>
  );
}
