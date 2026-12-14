import { cn } from '@/lib/utils';
import { ShellNav, type ShellCounts } from './shell-nav';

/**
 * 浮动玻璃菜单卡（2.6.1 壳层 v4；2.6.3 固定壳）：≥900 显示；900–1199 恒 rail、≥1200 可收起。
 * 卡是固定 100dvh 壳层 body 行内卡（不再依赖 sticky），高度由 token 公式固定。
 * 品牌在顶栏胶囊（2.6.5 共享 BrandLogo/BrandWordmark），卡内只放导航与版本。
 */
export function ShellSidebar({
  counts,
  version,
  expanded,
}: {
  counts: ShellCounts;
  version: string;
  expanded: boolean;
}) {
  return (
    <aside
      id="shell-sidebar"
      data-testid="shell-sidebar"
      className={cn('sd-shell-card hidden lg:flex', expanded ? 'p-3' : 'p-2.5')}
    >
      <ShellNav counts={counts} expanded={expanded} />

      <div
        className={cn(
          'mt-2 flex shrink-0 items-center border-t border-sidebar-border',
          expanded ? 'min-h-10 px-2' : 'min-h-10 justify-center',
        )}
      >
        {expanded ? (
          <div className="flex min-w-0 flex-col">
            <span className="font-mono text-nav-group text-sidebar-muted">v{version || '—'}</span>
            <span className="truncate text-nav-group text-sidebar-muted">本地部署</span>
          </div>
        ) : (
          <span className="font-mono text-[10px] text-sidebar-muted">v{version || '—'}</span>
        )}
      </div>
    </aside>
  );
}
