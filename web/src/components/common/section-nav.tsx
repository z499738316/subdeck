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
  /** 竖排断点：默认 `xl`(1200)；<1200 为横向 48 滚动条。 */
  layout?: 'lg' | 'xl';
  testId?: string;
}

function navLayoutClass(layout: 'lg' | 'xl'): string {
  return layout === 'xl'
    ? 'max-[1199px]:h-12 max-[1199px]:py-0 min-[1200px]:w-[240px] min-[1200px]:flex-col min-[1200px]:border-r min-[1200px]:border-b-0 min-[1200px]:py-0 min-[1200px]:pr-4'
    : 'max-lg:h-12 max-lg:py-0 lg:w-[240px] lg:flex-col lg:border-r lg:border-b-0 lg:py-0 lg:pr-4';
}

function itemLayoutClass(layout: 'lg' | 'xl'): string {
  return layout === 'xl' ? 'min-[1200px]:w-full' : 'lg:w-full';
}

function activeBarClass(layout: 'lg' | 'xl'): string {
  return layout === 'xl' ? 'max-[1199px]:hidden' : 'max-lg:hidden';
}

function descriptionClass(layout: 'lg' | 'xl', active: boolean): string {
  const wrap = layout === 'xl' ? 'min-[1200px]:whitespace-normal' : 'lg:whitespace-normal';
  // 激活项底为 bg-accent-soft：text-dim 在深色主题对比度不足（axe color-contrast），改用 text-muted。
  return `${wrap} ${active ? 'text-muted' : 'text-dim'}`;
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
  layout: 'lg' | 'xl';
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
          'relative flex min-h-11 shrink-0 flex-col items-start justify-center gap-0.5 rounded-sm border border-transparent px-3 text-left text-label font-medium max-[1199px]:whitespace-nowrap',
          itemLayoutClass(layout),
          active
            ? 'border-accent-border bg-accent-soft text-accent'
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
        <span className="flex w-full items-center justify-between gap-2">
          {item.label}
          {typeof item.count === 'number' ? (
            <span className="rounded-xs border border-border-soft bg-surface-sunken px-1.5 font-mono text-hint text-muted num">
              {item.count}
            </span>
          ) : null}
        </span>
        {item.description ? (
          <span className={cn('text-hint', descriptionClass(layout, active))}>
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
  layout = 'xl',
  testId,
}: SectionNavProps) {
  return (
    <nav
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        'sd-scroll-x flex items-stretch gap-1 border-b border-border-soft',
        navLayoutClass(layout),
        sticky && 'sticky top-0 z-[var(--z-sticky)] bg-surface py-2',
        className,
      )}
    >
      {renderNavItems({ items, value, onChange, layout })}
    </nav>
  );
}
