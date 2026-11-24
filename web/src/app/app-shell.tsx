import { useRef, type RefObject } from 'react';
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

/** 设置页 ≥1024 双栏独立滚动：壳高度锁到视口，body 不产生设置页整页滚动（02-ui §3.2）。 */
function shellContentClass(isSettings: boolean): string {
  return cn(
    'flex flex-col pt-[calc(var(--layout-appbar)+env(safe-area-inset-top))] pb-[calc(var(--layout-footer-mobile)+var(--layout-bottomnav)+env(safe-area-inset-bottom))] lg:pt-0 lg:pb-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    isSettings
      ? 'max-[1023px]:min-h-dvh min-[1024px]:h-[calc(100dvh-var(--layout-appbar))] min-[1024px]:min-h-0'
      : 'min-h-dvh lg:min-h-[calc(100dvh-var(--layout-appbar))]',
  );
}

function pageWrapperClass(isEditor: boolean, isSettings: boolean): string {
  return cn(
    'sd-page-gutter mx-auto flex w-full flex-1 flex-col pt-4 lg:pt-5',
    isEditor ? 'max-w-[var(--layout-editor-max)]' : 'max-w-[var(--layout-content-max)]',
    isSettings && 'min-[1024px]:min-h-0',
  );
}

function shellContentRegion({
  isEditor,
  isSettings,
  mainRef,
  pathname,
}: {
  isEditor: boolean;
  isSettings: boolean;
  mainRef: RefObject<HTMLElement | null>;
  pathname: string;
}) {
  return (
    <div data-testid="shell-content" className={shellContentClass(isSettings)}>
      <main
        ref={mainRef}
        id="main-content"
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col pb-4 outline-none lg:pb-3"
      >
        <div className={pageWrapperClass(isEditor, isSettings)}>
          <div
            key={pathname}
            className={cn(
              'sd-page-enter flex-1',
              isSettings && 'min-[1024px]:flex min-[1024px]:min-h-0',
            )}
          >
            <Outlet />
          </div>
        </div>
      </main>
    </div>
  );
}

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
  const isSettings = location.pathname.startsWith('/settings');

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
      {shellContentRegion({
        isEditor,
        isSettings,
        mainRef,
        pathname: location.pathname,
      })}
      <MobileNav />
      <ShellFooter
        icpNumber={me.data?.icpNumber ?? ''}
        policeNumber={me.data?.policeNumber ?? ''}
      />
    </div>
  );
}
