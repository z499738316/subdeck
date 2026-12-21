import { ArrowLeft, PanelLeft, PanelLeftClose, Puzzle } from 'lucide-react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { BrandLogo, BrandWordmark } from '@/components/common/brand';
import { shouldInterceptBackClick } from '@/components/common/page-header-model';
import { useEditorBack } from './use-editor-back';
import { currentPageLabel } from './navigation';
import { usePluginPageLabel } from './plugin-page-label';
import { AccountMenu } from './account-menu';
import { ShellBreadcrumb } from './breadcrumb';
import { ThemeMenu } from './theme-menu';

function CollapseButton({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-controls="shell-sidebar"
      aria-label={expanded ? '收起侧栏' : '展开侧栏'}
      title={expanded ? '收起侧栏' : '展开侧栏'}
      data-testid="sidebar-collapse"
      className="hidden size-10 xl:inline-flex"
    >
      {expanded ? (
        <PanelLeftClose aria-hidden className="size-4" />
      ) : (
        <PanelLeft aria-hidden className="size-4" />
      )}
    </Button>
  );
}

/** 顶栏品牌胶囊（2.6.5）：28 logo + 15 单行渐变字标；高度 44、左缘 24/16 不变。 */
function BrandPill() {
  return (
    <NavLink
      to="/"
      end
      aria-label="subdeck 首页"
      className="flex min-h-[var(--layout-brand-pill)] shrink-0 items-center gap-2 rounded-full border border-accent-border bg-accent-soft py-1.5 pl-1.5 pr-3.5"
    >
      <BrandLogo size="sm" />
      <BrandWordmark size="md" />
    </NavLink>
  );
}

/** ≥900 顶栏：通栏玻璃头 + 居中 frame；品牌胶囊 + 折叠 + 面包屑 + 主题/账号。 */
export function DesktopTopBar({
  username,
  expanded,
  onToggle,
}: {
  username: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <header
      data-testid="shell-topbar"
      className="sd-chrome sd-chrome-topbar z-[var(--z-appbar)] hidden h-[var(--layout-appbar)] shrink-0 lg:flex"
    >
      <div className="sd-shell-frame flex h-full items-center gap-3">
        <BrandPill />
        <CollapseButton expanded={expanded} onToggle={onToggle} />
        <ShellBreadcrumb />
        <div className="ml-auto flex items-center gap-2">
          <ThemeMenu compact />
          <AccountMenu username={username} />
        </div>
      </div>
    </header>
  );
}

function isDetailRoute(pathname: string): boolean {
  return (
    pathname.startsWith('/r/') ||
    pathname.startsWith('/subscriptions/') ||
    pathname.startsWith('/profile/') ||
    pathname.startsWith('/aggregates/mcp/') ||
    pathname.startsWith('/plugins/')
  );
}

/** 移动顶栏返回的静态落点：按路由派生所属类型页（02-ui §4.4）。 */
function mobileBackTarget(pathname: string): string {
  if (pathname.startsWith('/profile/')) return '/aggregates?kind=profile';
  if (pathname.startsWith('/aggregates/mcp/')) return '/aggregates?kind=mcp';
  if (pathname.startsWith('/subscriptions/')) return '/subscriptions';
  if (pathname.startsWith('/plugins/')) return '/plugins';
  return '/';
}

/** <900 顶栏：返回/品牌 + 当前页 + 主题/账号；玻璃头、无实底边框。 */
export function MobileTopBar({ username }: { username: string }) {
  const { pathname } = useLocation();
  const detail = isDetailRoute(pathname);
  // /plugins/:id 时顶栏页名跟随显示名（数据未到达回退「插件」）；其余路由用静态页名。
  const label = usePluginPageLabel(pathname) ?? currentPageLabel(pathname);
  const fallback = mobileBackTarget(pathname);
  const back = useEditorBack(fallback);
  return (
    <header
      data-testid="mobile-topbar"
      className="sd-chrome sd-chrome-topbar z-[var(--z-appbar)] flex h-[calc(var(--layout-appbar)+env(safe-area-inset-top))] shrink-0 items-end pt-[env(safe-area-inset-top)] lg:hidden"
    >
      <div className="flex h-[var(--layout-appbar)] w-full items-center gap-2 px-3.5">
        {detail ? (
          <Link
            to={fallback}
            aria-label="返回"
            onClick={(event) => {
              if (!shouldInterceptBackClick(event)) return;
              event.preventDefault();
              back.go();
            }}
            className="grid size-10 shrink-0 place-items-center rounded-sm text-muted hover:bg-surface-hover hover:text-text"
          >
            <ArrowLeft aria-hidden className="size-4" />
          </Link>
        ) : (
          <Link
            to="/"
            aria-label="subdeck 首页"
            className="flex shrink-0 items-center justify-center rounded-sm max-lg:min-h-[var(--tap-min)] max-lg:w-[var(--tap-min)]"
          >
            <BrandLogo size="sm" />
          </Link>
        )}
        <span className="min-w-0 truncate text-body font-medium text-text">{label}</span>
        <div className="ml-auto flex items-center gap-0.5">
          {!pathname.startsWith('/plugins') ? (
            <Link
              to="/plugins"
              aria-label="插件管理"
              title="插件管理"
              data-testid="mobile-plugin-entry"
              className="grid size-10 shrink-0 place-items-center rounded-sm text-muted hover:bg-surface-hover hover:text-text"
            >
              <Puzzle aria-hidden className="size-[18px]" />
            </Link>
          ) : null}
          <ThemeMenu compact />
          <AccountMenu username={username} />
        </div>
      </div>
    </header>
  );
}
