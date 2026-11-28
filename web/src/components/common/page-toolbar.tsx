import type { CSSProperties, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { IconPod } from './icon-pod';

/** 页面筛选卡/工具条（02-ui §15.6.1）：12 卡、顶光渐变、1px 描边，收拢搜索/筛选/视图/刷新。 */
export function PageToolbar({
  children,
  ariaLabel,
  className,
}: {
  children: ReactNode;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
      className={cn(
        'sd-surface-card mb-6 flex flex-col gap-3 p-4 md:flex-row md:flex-wrap md:items-center',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** 统计卡（02-ui §4.3）：IconPod 40 + label 13 + 数值 32/36 + hint 12；390 2×2、900 4 列。 */
export interface StatItem {
  key?: string;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'default' | 'accent' | 'success' | 'warn' | 'danger' | 'info';
  icon?: LucideIcon;
  trend?: { text: ReactNode; direction?: 'up' | 'down' | 'flat' };
}

const TONE_CLASS: Record<NonNullable<StatItem['tone']>, string> = {
  default: 'text-text',
  accent: 'text-accent',
  success: 'text-success',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-info',
};

/** 统计 tile 顶部 2px tone 线（02-ui §15.6.1）：装饰色与数值色同源。 */
const TONE_TOKEN: Record<NonNullable<StatItem['tone']>, string> = {
  default: 'var(--color-muted)',
  accent: 'var(--color-accent)',
  success: 'var(--color-success)',
  warn: 'var(--color-warn)',
  danger: 'var(--color-danger)',
  info: 'var(--color-info)',
};

const TREND_CLASS: Record<NonNullable<NonNullable<StatItem['trend']>['direction']>, string> = {
  up: 'text-success',
  down: 'text-danger',
  flat: 'text-muted',
};

function statTestId(item: StatItem, index: number): string {
  return `stat-${item.key ?? `item-${index}`}`;
}

function StatCard({ item, index }: { item: StatItem; index: number }) {
  const Icon = item.icon;
  const trendDirection = item.trend?.direction ?? 'flat';
  return (
    <div
      data-testid={statTestId(item, index)}
      style={{ '--pod-tone': TONE_TOKEN[item.tone ?? 'default'] } as CSSProperties}
      className="sd-stat-tile flex min-w-0 items-start gap-3 p-4 md:p-6"
    >
      {Icon ? <IconPod kind="generic" size={40} icon={Icon} tone="var(--color-muted)" /> : null}
      <dl className="min-w-0 flex-1">
        <dt className="truncate text-label text-muted">{item.label}</dt>
        <dd
          className={cn(
            'mt-1 truncate font-mono text-display font-semibold leading-[1.1] tabular-nums',
            TONE_CLASS[item.tone ?? 'default'],
          )}
        >
          {item.value}
        </dd>
        {item.trend ? (
          <dd className={cn('mt-1 truncate text-hint', TREND_CLASS[trendDirection])}>
            {item.trend.text}
          </dd>
        ) : null}
        {item.hint ? <dd className="mt-1 truncate text-hint text-dim">{item.hint}</dd> : null}
      </dl>
    </div>
  );
}

export function StatStrip({
  items,
  className,
  variant = 'default',
  ariaLabel,
}: {
  items: StatItem[];
  className?: string;
  /** plain：无外框，用于 AI 概览等已在外层面板内的统计。 */
  variant?: 'default' | 'plain';
  ariaLabel?: string;
}) {
  if (variant === 'plain') {
    return (
      <dl
        data-testid="stat-grid"
        aria-label={ariaLabel ?? '统计'}
        className={cn(
          // plain：面板内不再叠边/阴影，只用 10px 井底与 1px 分隔线。
          'grid grid-cols-2 gap-px overflow-hidden rounded-[10px] bg-[var(--sd-inner-border)] lg:grid-cols-4',
          className,
        )}
      >
        {items.map((item) => (
          <div key={item.key ?? item.label} className="min-w-0 bg-[var(--sd-inner-bg)] p-3">
            <dt className="truncate text-hint text-muted">{item.label}</dt>
            <dd
              className={cn(
                'mt-1 truncate font-mono text-[28px] font-semibold leading-[1.1] tabular-nums lg:text-[32px]',
                TONE_CLASS[item.tone ?? 'default'],
              )}
            >
              {item.value}
            </dd>
            {item.hint ? <dd className="mt-0.5 truncate text-hint text-dim">{item.hint}</dd> : null}
          </div>
        ))}
      </dl>
    );
  }
  return (
    <div
      data-testid="stat-grid"
      aria-label={ariaLabel ?? '统计'}
      className={cn('grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6', className)}
    >
      {items.map((item, index) => (
        <StatCard key={item.key ?? item.label} item={item} index={index} />
      ))}
    </div>
  );
}
