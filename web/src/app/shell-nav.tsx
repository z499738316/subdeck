import { Link, useLocation } from 'react-router-dom';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { NAV_ITEMS, currentNavKey } from './navigation';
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

function NavCount({ value, failed }: { value: string; failed?: boolean }) {
  return (
    <span
      className="ml-auto font-mono text-meta text-muted num max-xl:hidden"
      title={failed ? '计数加载失败，可刷新后重试' : undefined}
    >
      {value}
    </span>
  );
}

export function ShellNav({ counts }: { counts: ShellCounts }) {
  const { pathname } = useLocation();
  const currentKey = currentNavKey(pathname);
  return (
    <nav aria-label="主导航" className="flex flex-1 flex-col gap-1 p-3">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const count = countFor(item.key, counts);
        const active = item.key === currentKey;
        return (
          <Tooltip key={item.key}>
            <TooltipTrigger asChild>
              <Link
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'sd-pressable relative flex min-h-10 items-center gap-2 rounded-sm border border-transparent px-2.5 text-label text-muted transition-colors hover:bg-surface-hover hover:text-text',
                  'max-xl:justify-center max-xl:px-0',
                  active && 'border-accent-border bg-accent-soft text-text',
                )}
              >
                {active ? (
                  <span
                    aria-hidden
                    className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-accent"
                  />
                ) : null}
                <Icon aria-hidden className="hidden size-[18px] max-xl:block" />
                <span className="font-mono text-meta font-medium text-accent max-xl:hidden">
                  {item.index}
                </span>
                <span className="max-xl:hidden">{item.label}</span>
                {count !== null ? (
                  <NavCount value={count} failed={failedFor(item.key, counts)} />
                ) : null}
              </Link>
            </TooltipTrigger>
            <TooltipContent side="right" className="xl:hidden">
              {item.label}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </nav>
  );
}
