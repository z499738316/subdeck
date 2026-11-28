import { useEffect, useRef, type RefObject } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useMediaQuery } from '@/hooks/use-ui';
import { useAggregates, useMe, useResources } from '@/hooks/use-data';
import { cn } from '@/lib/utils';
import { BootSplash } from './boot-splash';
import { MobileNav } from './mobile-nav';
import { currentPageLabel } from './navigation';
import { RouteEffects } from './route-effects';
import { toggleSidebar, useShellStore } from './shell-store';
import { ShellFooter } from './shell-footer';
import { ShellSidebar } from './shell-sidebar';
import { DesktopTopBar, MobileTopBar } from './shell-topbars';
import { TabsBar } from './tabs-bar';

/** 宽屏（≥1200）才允许手动收起；900–1199 恒为 rail。 */
function useExpandedSidebar(): boolean {
  const wide = useMediaQuery('(min-width: 1200px)');
  const { sidebar } = useShellStore();
  return wide && sidebar === 'expanded';
}

function useSidebarAttribute(expanded: boolean): void {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.sidebar = expanded ? 'expanded' : 'rail';
    return () => {
      delete root.dataset.sidebar;
    };
  }, [expanded]);
}

function SkipLink({ mainRef }: { mainRef: RefObject<HTMLElement | null> }) {
  const focusMain = () => mainRef.current?.focus();
  return (
    <nav aria-label="跳到主内容">
      <a
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          focusMain();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[var(--z-toast)] focus:rounded-sm focus:border focus:border-accent-border focus:bg-surface-raised focus:px-3 focus:py-2 focus:text-label focus:text-text"
      >
        跳到主内容
      </a>
    </nav>
  );
}

function isEditorRoute(pathname: string): boolean {
  return (
    pathname.startsWith('/r/') ||
    pathname.startsWith('/subscriptions/') ||
    pathname.startsWith('/profile/') ||
    pathname.startsWith('/aggregates/mcp/')
  );
}

function shellCounts(
  resources: ReturnType<typeof useResources>,
  aggregates: ReturnType<typeof useAggregates>,
) {
  return {
    resources:
      resources.isPending || resources.isError ? '—' : String(resources.data?.items.length ?? '—'),
    aggregates:
      aggregates.isPending || aggregates.isError
        ? '—'
        : String(aggregates.data?.items.length ?? '—'),
    resourcesFailed: resources.isError,
    aggregatesFailed: aggregates.isError,
  };
}

function ShellContent({
  mainRef,
  isEditor,
  pathname,
  tabTitle,
}: {
  mainRef: RefObject<HTMLElement | null>;
  isEditor: boolean;
  pathname: string;
  tabTitle: string;
}) {
  return (
    <div
      data-testid="shell-content"
      className="flex flex-1 flex-col lg:pb-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]"
    >
      <main className="flex min-h-0 flex-1 flex-col">
        <div
          ref={(node) => {
            mainRef.current = node;
          }}
          id="main-content"
          role="tabpanel"
          tabIndex={-1}
          aria-label={tabTitle}
          className="flex min-h-0 flex-1 flex-col outline-none"
        >
          <div
            className={cn(
              'sd-page-gutter mx-auto flex w-full flex-1 flex-col py-4',
              isEditor ? 'max-w-[var(--layout-editor-max)]' : 'max-w-[var(--layout-content-max)]',
            )}
          >
            <div key={pathname} className="sd-page-enter flex flex-1 flex-col">
              <Outlet />
            </div>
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
  const expanded = useExpandedSidebar();
  const { activeKey, tabs } = useShellStore();
  useSidebarAttribute(expanded);

  if (me.isPending) return <BootSplash />;

  const activeTab = tabs.find((tab) => tab.key === activeKey);
  const tabTitle = activeTab?.title ?? currentPageLabel(location.pathname);
  const isEditor = isEditorRoute(location.pathname);

  return (
    <div className="sd-shell-backdrop flex min-h-dvh flex-col bg-bg pb-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))] lg:pb-0 lg:pl-[var(--layout-shell)]">
      <SkipLink mainRef={mainRef} />
      <RouteEffects mainRef={mainRef} />
      {/* DOM 顺序 = 视觉/键盘顺序：顶栏 → 会话标签 → 浮动菜单卡 → 内容。 */}
      <DesktopTopBar
        username={me.data?.username ?? ''}
        expanded={expanded}
        onToggle={toggleSidebar}
      />
      <MobileTopBar username={me.data?.username ?? ''} />
      <TabsBar />
      <ShellSidebar
        counts={shellCounts(resources, aggregates)}
        version={me.data?.version ?? ''}
        expanded={expanded}
      />
      <ShellContent
        mainRef={mainRef}
        isEditor={isEditor}
        pathname={location.pathname}
        tabTitle={tabTitle}
      />
      <MobileNav />
      <ShellFooter
        icpNumber={me.data?.icpNumber ?? ''}
        policeNumber={me.data?.policeNumber ?? ''}
      />
    </div>
  );
}
