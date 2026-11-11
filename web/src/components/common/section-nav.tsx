import { cn } from '@/lib/utils';

export interface SectionNavItem {
  key: string;
  label: string;
  description?: string;
  count?: number;
  disabledReason?: string;
}

export interface SectionNavProps {
  items: SectionNavItem[];
  value: string;
  onChange: (key: string) => void;
  sticky?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function SectionNav({
  items,
  value,
  onChange,
  sticky,
  ariaLabel = '分区导航',
  className,
}: SectionNavProps) {
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        'sd-scroll-x flex gap-1 border-b border-border-soft pb-2 lg:flex-col lg:border-b-0 lg:border-r lg:pb-0 lg:pr-3',
        sticky &&
          'sticky top-[calc(var(--layout-appbar)+env(safe-area-inset-top))] z-[var(--z-sticky)] bg-bg py-2 lg:top-[var(--layout-appbar)]',
        className,
      )}
    >
      {items.map((item) => {
        const active = item.key === value;
        const disabled = Boolean(item.disabledReason);
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onChange(item.key)}
            disabled={disabled}
            title={item.disabledReason}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative flex min-h-10 shrink-0 flex-col items-start gap-0.5 rounded-sm border border-transparent px-3 py-1.5 text-left lg:w-full',
              active
                ? 'border-accent-border bg-accent-soft text-text'
                : 'text-muted hover:bg-surface-hover hover:text-text',
              disabled && 'border-border text-dim',
            )}
          >
            {active ? (
              <span
                aria-hidden
                className="absolute inset-y-1 left-0 w-[3px] rounded-full bg-accent max-lg:hidden"
              />
            ) : null}
            <span className="flex w-full items-center justify-between gap-2 text-label font-medium">
              {item.label}
              {typeof item.count === 'number' ? (
                <span className="font-mono text-meta text-muted num">{item.count}</span>
              ) : null}
            </span>
            {item.description ? (
              <span className="text-meta text-dim lg:whitespace-normal">{item.description}</span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
