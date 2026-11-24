import * as React from 'react';
import { X } from 'lucide-react';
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
  /** 资源类选择器显示内部 ID；按名称关联的订阅选择器关闭。 */
  showId?: boolean;
}

function toggle(list: Array<number | string>, id: number | string): Array<number | string> {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

function idBadge(optionId: number | string, showId: boolean) {
  if (!showId || typeof optionId !== 'number') return null;
  return <span className="font-mono text-meta text-dim">#{optionId}</span>;
}

function SelectorRow({
  option,
  checked,
  id,
  showId,
  onToggle,
}: {
  option: SelectorOption;
  checked: boolean;
  id: string;
  showId: boolean;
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
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="truncate text-body text-text">{option.label}</span>
          {idBadge(option.id, showId)}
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

function SelectedChips({
  options,
  selected,
  showId,
  onChange,
  testId,
}: {
  options: SelectorOption[];
  selected: Array<number | string>;
  showId: boolean;
  onChange: (next: Array<number | string>) => void;
  testId?: string;
}) {
  if (!selected.length) return null;
  return (
    <div
      className="flex min-w-0 flex-wrap gap-1"
      data-testid={testId ? `${testId}-selected` : 'selector-selected'}
    >
      {selected.map((id) => {
        const option = options.find((item) => item.id === id);
        const label = option?.label || '已移除';
        return (
          <span
            key={String(id)}
            className="inline-flex max-w-full items-center gap-1 rounded-xs border border-border-soft bg-surface-raised px-1.5 py-0.5 text-meta text-text-soft"
          >
            <span className="min-w-0 truncate">{label}</span>
            {idBadge(id, showId)}
            <button
              type="button"
              className="shrink-0 rounded-xs p-0.5 text-muted hover:text-text"
              aria-label={`移除 ${label}`}
              onClick={() => onChange(toggle(selected, id))}
            >
              <X aria-hidden className="size-3" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

function selectorToolbar({
  searchable,
  query,
  onQueryChange,
  optionCount,
  enabledOptions,
  selectedCount,
  allSelected,
  onChange,
}: {
  searchable: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  optionCount: number;
  enabledOptions: SelectorOption[];
  selectedCount: number;
  allSelected: boolean;
  onChange: (next: Array<number | string>) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {searchable && optionCount > 6 ? (
        <SearchInput
          value={query}
          onChange={onQueryChange}
          placeholder="搜索名称或 ID"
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
        已选 {selectedCount} / {optionCount}
      </span>
    </div>
  );
}

function selectorListBox({
  filtered,
  selected,
  showId,
  testId,
  emptyText,
  query,
  maxHeight,
  onChange,
}: {
  filtered: SelectorOption[];
  selected: Array<number | string>;
  showId: boolean;
  testId?: string;
  emptyText: string;
  query: string;
  maxHeight: number;
  onChange: (next: Array<number | string>) => void;
}) {
  return (
    <div
      className="flex flex-col gap-1 overflow-y-auto rounded-sm border border-border-soft bg-surface-sunken p-1"
      style={{ maxHeight }}
    >
      {filtered.length ? (
        filtered.map((option) => (
          <SelectorRow
            key={option.id}
            option={option}
            checked={selected.includes(option.id)}
            id={`selector-${testId || 'list'}-${option.id}`}
            showId={showId}
            onToggle={() => onChange(toggle(selected, option.id))}
          />
        ))
      ) : (
        <p className="px-2 py-4 text-center text-meta text-muted">
          {query.trim() ? '没有匹配的资源' : emptyText}
        </p>
      )}
    </div>
  );
}

export function SelectorList({
  options,
  selected,
  onChange,
  emptyText = '暂无可关联资源',
  searchable = true,
  maxHeight = 280,
  testId,
  showId = true,
}: SelectorListProps) {
  const [query, setQuery] = React.useState('');
  const filtered = React.useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return options;
    return options.filter((option) => {
      const haystack = [option.label, option.meta ?? '', String(option.id), `#${option.id}`];
      return haystack.some((value) => value.toLowerCase().includes(text));
    });
  }, [options, query]);
  const enabledOptions = options.filter((option) => !option.disabledReason);
  const allSelected =
    enabledOptions.length > 0 && enabledOptions.every((option) => selected.includes(option.id));
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={testId}>
      {selectorToolbar({
        searchable,
        query,
        onQueryChange: setQuery,
        optionCount: options.length,
        enabledOptions,
        selectedCount: selected.length,
        allSelected,
        onChange,
      })}
      <SelectedChips
        options={options}
        selected={selected}
        showId={showId}
        onChange={onChange}
        testId={testId}
      />
      {selectorListBox({
        filtered,
        selected,
        showId,
        testId,
        emptyText,
        query,
        maxHeight,
        onChange,
      })}
    </div>
  );
}
