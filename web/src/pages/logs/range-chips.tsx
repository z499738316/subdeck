import { FilterChip } from '@/components/common/filter-bar';
import { rangeLabel } from './logs-labels';

export function RangeChips<T extends string>({
  value,
  options,
  onChange,
  label = '时间范围',
}: {
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
  label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      {options.map((option) => (
        <FilterChip key={option} active={option === value} onClick={() => onChange(option)}>
          {rangeLabel(option)}
        </FilterChip>
      ))}
    </div>
  );
}
