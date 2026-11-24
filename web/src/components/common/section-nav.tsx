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
  /** 竖排断点：默认 `lg`(900)；设置页用 `1024` 专用双栏断点（02-ui §3.3）。 */
  layout?: 'lg' | '1024';
  testId?: string;
}

function navLayoutClass(layout: 'lg' | '1024'): string {
  return layout === '1024'
    ? 'min-[1024px]:flex-col min-[1024px]:border-r min-[1024px]:border-b-0 min-[1024px]:pb-0 min-[1024px]:pr-3'
    : 'lg:flex-col lg:border-r lg:border-b-0 lg:pb-0 lg:pr-3';
}

function itemLayoutClass(layout: 'lg' | '1024'): string {
  return layout === '1024' ? 'min-[1024px]:w-full' : 'lg:w-full';
}

function activeBarClass(layout: 'lg' | '1024'): string {
  return layout === '1024' ? 'max-[1023px]:hidden' : 'max-lg:hidden';
}

function descriptionClass(layout: 'lg' | '1024'): string {
  return layout === '1024' ? 'min-[1024px]:whitespace-normal' : 'lg:whitespace-normal';
}

function renderNavItems({
  items,
  value,
  onChange,
  layout,
}: {
  items: SectionNavItem[];
  value: string;
  onChange: (key: string) => void;
  layout: 'lg' | '1024';
}) {
  return items.map((item) => {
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
          'relative flex min-h-10 shrink-0 flex-col items-start gap-0.5 rounded-sm border border-transparent px-3 py-1.5 text-left',
          itemLayoutClass(layout),
          active
            ? 'border-accent-border bg-accent-soft text-text'
            : 'text-muted hover:bg-surface-hover hover:text-text',
          disabled && 'border-border text-dim',
        )}
      >
        {active ? (
          <span
            aria-hidden
            className={cn(
              'absolute inset-y-1 left-0 w-[3px] rounded-full bg-accent',
              activeBarClass(layout),
            )}
          />
        ) : null}
        <span className="flex w-full items-center justify-between gap-2 text-label font-medium">
          {item.label}
          {typeof item.count === 'number' ? (
            <span className="font-mono text-meta text-muted num">{item.count}</span>
          ) : null}
        </span>
        {item.description ? (
          <span className={cn('text-meta text-dim', descriptionClass(layout))}>
            {item.description}
          </span>
        ) : null}
      </button>
    );
  });
}

export function SectionNav({
  items,
  value,
  onChange,
  sticky,
  ariaLabel = '分区导航',
  className,
  layout = 'lg',
  testId,
}: SectionNavProps) {
  return (
    <nav
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        'sd-scroll-x flex gap-1 border-b border-border-soft pb-2',
        navLayoutClass(layout),
        sticky &&
          'sticky top-[calc(var(--layout-appbar)+env(safe-area-inset-top))] z-[var(--z-sticky)] bg-bg py-2 lg:top-[var(--layout-appbar)]',
        className,
      )}
    >
      {renderNavItems({ items, value, onChange, layout })}
    </nav>
  );
}
