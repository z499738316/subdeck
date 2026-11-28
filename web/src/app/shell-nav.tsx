import { Link, useLocation } from 'react-router-dom';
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
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-nav font-medium">{item.label}</span>
            {count !== null ? <NavCount value={count} failed={failed} /> : null}
          </span>
          <span
            className="sd-nav-desc min-w-0 truncate text-hint text-sidebar-muted"
            title={item.description}
          >
            {item.description}
          </span>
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
          className={cn('sd-nav-item', !expanded && 'justify-center px-0')}
          data-testid={`sidebar-${item.key}`}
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
        <span className="mt-0.5 block text-hint text-muted">{item.description}</span>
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

export function ShellNav({ counts, expanded }: { counts: ShellCounts; expanded: boolean }) {
  const { pathname } = useLocation();
  const currentKey = currentNavKey(pathname);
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
          items={group.items}
          expanded={expanded}
          currentKey={currentKey}
          counts={counts}
        />
      ))}
    </nav>
  );
}
