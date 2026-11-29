import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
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
  const focusMain = () => mainRef.current?.focus({ preventScroll: true });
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

/**
 * 内容列（2.6.3 固定内容框）：框负责视觉与圆角裁剪，框内唯一纵向滚动容器
 * `sd-shell-scroll` 包住按 pathname 重挂载的页面容器；滚动复位由 RouteEffects
 * 通过同一个 scrollRef 接管，容器本身不随路由重挂载。
 */
function ShellContent({
  setMainRef,
  scrollRef,
  isEditor,
  pathname,
  pageLabel,
}: {
  setMainRef: (node: HTMLElement | null) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  isEditor: boolean;
  pathname: string;
  pageLabel: string;
}) {
  return (
    <div data-testid="shell-content" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <main
        ref={setMainRef}
        id="main-content"
        tabIndex={-1}
        aria-label={pageLabel}
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        <div
          data-testid="shell-content-frame"
          className={cn(
            'sd-shell-content-frame',
            isEditor ? 'max-w-[var(--layout-editor-max)]' : 'max-w-[var(--layout-content-max)]',
          )}
        >
          <div ref={scrollRef} data-testid="shell-content-scroll" className="sd-shell-scroll">
            <div key={pathname} className="sd-page-enter flex flex-1 flex-col">
              <Outlet />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

/**
 * 编辑器路由把 html[data-shell-editor] 切到 true：tokens 据此把 body/frame 宽度
 * 扩到 --layout-editor-max（整包保存条也靠它对齐内容列）。首帧前写入避免宽度闪动。
 */
function useShellEditorAttribute(isEditor: boolean): void {
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!isEditor) return;
    root.dataset.shellEditor = 'true';
    return () => {
      delete root.dataset.shellEditor;
    };
  }, [isEditor]);
}

export function AppShell() {
  const me = useMe();
  const resources = useResources();
  const aggregates = useAggregates();
  const location = useLocation();
  const mainRef = useRef<HTMLElement | null>(null);
  // 稳定 ref 回调：避免每次渲染 detach/attach 造成 RouteEffects useLayoutEffect
  // 运行时 mainRef 短暂为 null，导致路由切换后 main 聚焦丢失。
  const setMainRef = useCallback((node: HTMLElement | null) => {
    mainRef.current = node;
  }, []);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const expanded = useExpandedSidebar();
  useSidebarAttribute(expanded);
  const isEditor = isEditorRoute(location.pathname);
  useShellEditorAttribute(isEditor);

  if (me.isPending) return <BootSplash />;

  const pageLabel = currentPageLabel(location.pathname);

  return (
    <div className="sd-shell-backdrop flex h-dvh flex-col overflow-hidden bg-bg pb-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))] lg:pb-0">
      <SkipLink mainRef={mainRef} />
      <RouteEffects mainRef={mainRef} scrollRef={scrollRef} />
      {/* DOM 顺序 = 视觉/键盘顺序：顶栏 → 居中 body（菜单卡 → 内容）。 */}
      <DesktopTopBar
        username={me.data?.username ?? ''}
        expanded={expanded}
        onToggle={toggleSidebar}
      />
      <MobileTopBar username={me.data?.username ?? ''} />
      <div data-testid="shell-body" className="sd-shell-body">
        <ShellSidebar
          counts={shellCounts(resources, aggregates)}
          version={me.data?.version ?? ''}
          expanded={expanded}
        />
        <ShellContent
          setMainRef={setMainRef}
          scrollRef={scrollRef}
          isEditor={isEditor}
          pathname={location.pathname}
          pageLabel={pageLabel}
        />
      </div>
      <MobileNav />
      <ShellFooter
        icpNumber={me.data?.icpNumber ?? ''}
        policeNumber={me.data?.policeNumber ?? ''}
      />
    </div>
  );
}
