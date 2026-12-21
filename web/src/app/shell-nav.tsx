import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { pluginIcon } from '@/lib/plugin-icons';
import { pluginMenuLabel } from '@/lib/plugin-name';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { NAV_GROUPS, currentNavKey, type NavItem } from './navigation';
import { cn } from '@/lib/utils';

export interface ShellCounts {
  resources: string;
  aggregates: string;
  resourcesFailed: boolean;
  aggregatesFailed: boolean;
}

function countFor(key: string, counts: ShellCounts): string | null {
  if (key === 'resources') return counts.resources;
  if (key === 'aggregates') return counts.aggregates;
  return null;
}

function failedFor(key: string, counts: ShellCounts): boolean {
  if (key === 'resources') return counts.resourcesFailed;
  if (key === 'aggregates') return counts.aggregatesFailed;
  return false;
}

/** 计数 chip：22×18、圆角 6、mono 11（02-ui §15.4.2）；加载失败显示 — 并带 title。 */
function NavCount({ value, failed }: { value: string; failed?: boolean }) {
  return (
    <span
      className="sd-nav-count inline-flex h-[18px] min-w-[22px] shrink-0 items-center justify-center rounded-[6px] bg-sidebar-hover px-1.5 font-mono text-nav-group leading-none text-sidebar-muted num"
      title={failed ? '计数加载失败，可刷新后重试' : undefined}
    >
      {value}
    </span>
  );
}

function hasCount(value: string): boolean {
  return value !== '—' && value !== '0' && value !== '';
}

function NavEntryBody({
  item,
  expanded,
  count,
  failed,
}: {
  item: NavItem;
  expanded: boolean;
  count: string | null;
  failed: boolean;
}) {
  const Icon = item.icon;
  const showDot = !expanded && count !== null && hasCount(count);
  return (
    <>
      <span className="sd-nav-icon">
        <Icon aria-hidden className="size-[18px]" />
      </span>
      {expanded ? (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate text-nav font-medium">{item.label}</span>
          {count !== null ? <NavCount value={count} failed={failed} /> : null}
        </span>
      ) : null}
      {showDot ? (
        <span
          aria-hidden
          className="absolute right-[7px] top-[7px] size-1.5 rounded-full bg-sidebar-accent"
        />
      ) : null}
    </>
  );
}

function NavEntry({
  item,
  active,
  expanded,
  counts,
}: {
  item: NavItem;
  active: boolean;
  expanded: boolean;
  counts: ShellCounts;
}) {
  const count = countFor(item.key, counts);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to={item.to}
          aria-current={active ? 'page' : undefined}
          aria-label={expanded ? undefined : item.label}
          data-active={active || undefined}
          title={item.title}
          className={cn('sd-nav-item', !expanded && 'justify-center px-0')}
          data-testid={item.testId ?? `sidebar-${item.key}`}
        >
          <NavEntryBody
            item={item}
            expanded={expanded}
            count={count}
            failed={failedFor(item.key, counts)}
          />
        </Link>
      </TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className={cn('max-w-[240px]', expanded && 'hidden')}
      >
        <span className="block text-label font-semibold text-text">
          {item.label}
          {count !== null ? ` · ${count}` : ''}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function NavGroup({
  label,
  items,
  expanded,
  currentKey,
  counts,
}: {
  label: string;
  items: NavItem[];
  expanded: boolean;
  currentKey: string | null;
  counts: ShellCounts;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-col gap-1.5"
      data-testid="sidebar-group"
    >
      {expanded ? (
        <div className="truncate px-2 pb-1 pt-3 font-mono text-nav-group font-semibold uppercase tracking-label text-sidebar-muted">
          {label}
        </div>
      ) : (
        <div aria-hidden className="mx-2 my-1 border-t border-sidebar-border" />
      )}
      {items.map((item) => (
        <NavEntry
          key={item.key}
          item={item}
          active={item.key === currentKey}
          expanded={expanded}
          counts={counts}
        />
      ))}
    </div>
  );
}

function usePluginMenuItems(): NavItem[] {
  const query = useQuery({
    queryKey: queryKeys.extensionsPlugins,
    queryFn: ({ signal }) => api.extensionsPlugins(signal),
    staleTime: 15_000,
    retry: false,
  });
  const items = query.data?.data?.items ?? [];
  return (
    items
      .filter((item) => item.enabled && item.menu?.label && item.hasUi)
      .slice()
      // 排序键为当前显示名（displayName || menu.label || name），同名按 id（02-ui §2.6）。
      .sort(
        (left, right) =>
          pluginMenuLabel(left).localeCompare(pluginMenuLabel(right), 'zh-CN') ||
          left.id.localeCompare(right.id),
      )
      .map((item) => {
        const label = pluginMenuLabel(item);
        const to = `/plugins/${encodeURIComponent(item.id)}`;
        return {
          key: `plugin:${item.id}`,
          label,
          shortLabel: label,
          to,
          title: label,
          icon: pluginIcon(item.menu?.icon),
          match: (pathname: string) => pathname === `/plugins/${item.id}` || pathname === to,
          testId: `sidebar-plugin-${item.id}`,
        };
      })
  );
}

function activeKeyOf(pathname: string, pluginItems: NavItem[]): string | null {
  const all = [...NAV_GROUPS.flatMap((group) => group.items), ...pluginItems];
  const found = all.find((item) => item.match(pathname));
  if (found) return found.key;
  if (pathname.startsWith('/plugins/')) return 'plugins';
  return currentNavKey(pathname);
}

export function ShellNav({ counts, expanded }: { counts: ShellCounts; expanded: boolean }) {
  const { pathname } = useLocation();
  const pluginItems = usePluginMenuItems();
  const currentKey = activeKeyOf(pathname, pluginItems);
  return (
    <nav
      aria-label="主导航"
      data-testid="shell-nav"
      className="flex flex-1 flex-col gap-2 overflow-y-auto p-1"
    >
      {NAV_GROUPS.map((group) => (
        <NavGroup
          key={group.key}
          label={group.label}
          items={group.key === 'extensions' ? [...group.items, ...pluginItems] : group.items}
          expanded={expanded}
          currentKey={currentKey}
          counts={counts}
        />
      ))}
    </nav>
  );
}
