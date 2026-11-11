import { useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useSceneRuntime } from '@/components/effects/use-scene-effects';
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
  useSceneRuntime();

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
    <div className="sd-app-ambient min-h-dvh bg-bg lg:pl-[var(--layout-rail)] xl:pl-[var(--layout-sidebar)]">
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
      <div
        data-testid="shell-content"
        className="flex min-h-dvh flex-col pt-[calc(var(--layout-appbar)+env(safe-area-inset-top))] pb-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))] lg:min-h-[calc(100dvh-var(--layout-appbar))] lg:pt-0 lg:pb-0"
      >
        <main
          ref={mainRef}
          id="main-content"
          tabIndex={-1}
          className="flex flex-1 flex-col pb-4 outline-none lg:pb-0"
        >
          <div
            className={cn(
              'mx-auto flex w-full flex-1 flex-col px-[var(--layout-gutter-sm)] pt-4 md:px-[var(--layout-gutter-md)] lg:pt-5 xl:px-[var(--layout-gutter)]',
              isEditor ? 'max-w-[var(--layout-editor-max)]' : 'max-w-[var(--layout-content-max)]',
            )}
          >
            <div key={location.pathname} className="sd-page-enter flex-1">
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
