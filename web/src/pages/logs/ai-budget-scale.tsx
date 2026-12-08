import { cn } from '@/lib/utils';
import { formatPercent } from '@/lib/format';

export interface BudgetTick {
  at: number;
  label: string;
  tone: 'accent' | 'warn' | 'danger';
}

export function budgetTicks(softPercent: number): BudgetTick[] {
  const soft = Math.min(95, Math.max(50, Number(softPercent) || 80));
  if (soft === 50) {
    return [
      { at: 50, label: '50% 软告警', tone: 'warn' },
      { at: 100, label: '100% 硬限额', tone: 'danger' },
    ];
  }
  return [
    { at: 50, label: '50% 提示', tone: 'accent' },
    { at: soft, label: `${soft}% 软告警`, tone: 'warn' },
    { at: 100, label: '100% 硬限额', tone: 'danger' },
  ];
}

const TICK_BG: Record<BudgetTick['tone'], string> = {
  accent: 'bg-accent',
  warn: 'bg-warn',
  danger: 'bg-danger',
};

const TICK_TEXT: Record<BudgetTick['tone'], string> = {
  accent: 'text-accent',
  warn: 'text-warn',
  danger: 'text-danger',
};

function fillClass(status: string): string {
  if (status === 'limit') return 'bg-danger';
  if (status === 'warn') return 'bg-warn';
  return 'bg-accent';
}

function reached(tick: BudgetTick, percent: number): boolean {
  return percent >= tick.at;
}

function ScaleBar({
  percent,
  ticks,
  status,
}: {
  percent: number;
  ticks: BudgetTick[];
  status: string;
}) {
  return (
    <span
      role="progressbar"
      aria-label="预算使用率"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      aria-valuetext={`使用率 ${formatPercent(percent)}；${ticks
        .map((tick) => `${tick.label}${reached(tick, percent) ? '到达' : '未到达'}`)
        .join('，')}`}
      className="relative flex h-2.5 w-full items-center"
    >
      <span
        className="relative h-1.5 w-full overflow-hidden rounded-xs bg-surface-active"
        aria-hidden
      >
        <span
          className={cn('block h-full rounded-xs', fillClass(status))}
          style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
        />
      </span>
      {ticks.map((tick) => (
        <span
          key={tick.at}
          aria-hidden
          className={cn(
            'absolute -top-[2px] h-[10px]',
            reached(tick, percent) ? cn('w-0.5', TICK_BG[tick.tone]) : 'w-px bg-border-strong',
          )}
          style={tick.at === 100 ? { right: 0 } : { left: `${tick.at}%` }}
        />
      ))}
    </span>
  );
}

function ScaleLegend({ percent, ticks }: { percent: number; ticks: BudgetTick[] }) {
  return (
    <div className="flex flex-wrap gap-x-1.5 gap-y-0.5 text-hint leading-tight">
      {ticks.map((tick) => {
        const on = reached(tick, percent);
        return (
          <span
            key={tick.at}
            className={cn(
              'inline-flex items-center gap-1',
              on ? cn('font-medium', TICK_TEXT[tick.tone]) : 'text-dim',
            )}
          >
            <span
              aria-hidden
              className={cn('size-1.5 rounded-full', on ? TICK_BG[tick.tone] : 'bg-border-strong')}
            />
            {tick.label}
            {on ? <span className="sr-only">（到达）</span> : null}
          </span>
        );
      })}
    </div>
  );
}

export function AiBudgetScale({
  percent,
  softPercent,
  status,
}: {
  percent: number;
  softPercent: number;
  status: string;
}) {
  const ticks = budgetTicks(softPercent);
  return (
    <div className="flex min-w-[168px] flex-col gap-1">
      <div className="flex items-center gap-2">
        <ScaleBar percent={percent} ticks={ticks} status={status} />
        <span className="whitespace-nowrap text-meta text-muted num">{formatPercent(percent)}</span>
      </div>
      <ScaleLegend percent={percent} ticks={ticks} />
    </div>
  );
}
