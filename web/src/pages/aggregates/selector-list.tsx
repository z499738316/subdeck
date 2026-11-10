import * as React from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/common/search-input';
import { cn } from '@/lib/utils';

export interface SelectorOption {
  id: number | string;
  label: string;
  meta?: string;
  disabledReason?: string;
  detail?: React.ReactNode;
}

export interface SelectorListProps {
  options: SelectorOption[];
  selected: Array<number | string>;
  onChange: (next: Array<number | string>) => void;
  emptyText?: string;
  searchable?: boolean;
  maxHeight?: number;
  testId?: string;
}

function toggle(list: Array<number | string>, id: number | string): Array<number | string> {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

function SelectorRow({
  option,
  checked,
  id,
  onToggle,
}: {
  option: SelectorOption;
  checked: boolean;
  id: string;
  onToggle: () => void;
}) {
  return (
    <label
      htmlFor={id}
      title={option.disabledReason}
      className={cn(
        'flex min-h-10 cursor-pointer items-start gap-2 rounded-xs px-2 py-1.5 hover:bg-surface-hover',
        option.disabledReason && 'cursor-not-allowed opacity-70',
      )}
    >
      <Checkbox
        id={id}
        checked={checked}
        disabled={Boolean(option.disabledReason)}
        onCheckedChange={() => {
          if (!option.disabledReason) onToggle();
        }}
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-body text-text">{option.label}</span>
          {option.meta ? (
            <span className="font-mono text-meta text-muted">{option.meta}</span>
          ) : null}
        </span>
        {option.disabledReason ? (
          <span className="block text-meta text-warn">{option.disabledReason}</span>
        ) : null}
        {option.detail}
      </span>
    </label>
  );
}

export function SelectorList({
  options,
  selected,
  onChange,
  emptyText = '没有可选成员',
  searchable = true,
  maxHeight = 280,
  testId,
}: SelectorListProps) {
  const [query, setQuery] = React.useState('');
  const filtered = React.useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(text) || option.meta?.toLowerCase().includes(text),
    );
  }, [options, query]);
  const enabledOptions = options.filter((option) => !option.disabledReason);
  const allSelected =
    enabledOptions.length > 0 && enabledOptions.every((option) => selected.includes(option.id));
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-2">
        {searchable && options.length > 6 ? (
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="搜索成员"
            className="min-w-[150px]"
          />
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          disabled={!enabledOptions.length}
          onClick={() => onChange(allSelected ? [] : enabledOptions.map((option) => option.id))}
        >
          {allSelected ? '全不选' : '全选可用'}
        </Button>
        <span className="text-meta text-muted">
          已选 {selected.length} / {options.length}
        </span>
      </div>
      <div
        className="flex flex-col gap-1 overflow-y-auto rounded-sm border border-border bg-surface-sunken p-1"
        style={{ maxHeight }}
      >
        {filtered.length ? (
          filtered.map((option) => (
            <SelectorRow
              key={option.id}
              option={option}
              checked={selected.includes(option.id)}
              id={`selector-${testId || 'list'}-${option.id}`}
              onToggle={() => onChange(toggle(selected, option.id))}
            />
          ))
        ) : (
          <p className="px-2 py-4 text-center text-meta text-muted">{emptyText}</p>
        )}
      </div>
    </div>
  );
}
