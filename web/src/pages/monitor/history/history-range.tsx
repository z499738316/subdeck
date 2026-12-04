import { Info } from 'lucide-react';
import type { MetricsRange } from '@/lib/api-types';
import { FilterChip } from '@/components/common/filter-bar';
import { HISTORY_RANGES } from './history-range-model';

/** 范围切换与 30 秒延迟说明（历史对话框工具栏）。 */

export function HistoryRange({
  range,
  onChange,
  showLagNote = false,
  activeRef,
}: {
  range: MetricsRange;
  onChange: (next: MetricsRange) => void;
  showLagNote?: boolean;
  activeRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label="时间范围"
        data-testid="history-range"
        className="flex flex-wrap items-center gap-1"
      >
        {HISTORY_RANGES.map((item) => (
          <RangeChip
            key={item.value}
            item={item}
            active={range === item.value}
            buttonRef={range === item.value ? activeRef : undefined}
            onSelect={() => {
              if (item.value !== range) onChange(item.value);
            }}
          />
        ))}
      </div>
      {showLagNote ? (
        <span
          data-testid="history-lag-note"
          className="ml-auto inline-flex items-center gap-1 text-hint text-dim max-md:basis-full"
        >
          <Info aria-hidden className="size-3.5" />
          最新点可能延迟约 30 秒
        </span>
      ) : null}
    </div>
  );
}

function RangeChip({
  item,
  active,
  onSelect,
  buttonRef,
}: {
  item: { value: MetricsRange; label: string };
  active: boolean;
  onSelect: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <FilterChip
      active={active}
      onClick={onSelect}
      testId={`history-range-${item.value}`}
      buttonRef={buttonRef}
    >
      {item.label}
    </FilterChip>
  );
}
