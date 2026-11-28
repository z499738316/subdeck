import { cn } from '@/lib/utils';
import { ShellNav, type ShellCounts } from './shell-nav';

/** 品牌标：顶栏品牌胶囊与移动顶栏/登录页共用图形（纯 CSS，不引外部图标库）。 */
export function BrandMark({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 grid-cols-3 items-end rounded-xs border border-sidebar-accent/40 bg-sidebar-active',
        size === 'sm' ? 'size-7 gap-[2px] p-1' : 'size-8 gap-[3px] p-1',
        'max-lg:group-focus-visible/hit:outline-2 max-lg:group-focus-visible/hit:outline-offset-2 max-lg:group-focus-visible/hit:outline-focus',
      )}
    >
      <span className="h-1.5 w-full bg-sidebar-accent" />
      <span className="h-3.5 w-full bg-sidebar-accent" />
      <span className="h-2.5 w-full bg-sidebar-accent" />
    </span>
  );
}

/**
 * 浮动玻璃菜单卡（02-ui §15.3）：≥900 显示；900–1199 恒 rail、≥1200 可收起。
 * 卡片从顶栏 + 标签条下方开始，不再全高贴边；品牌在顶栏胶囊，卡内只放导航与版本。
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
