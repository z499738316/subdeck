import * as React from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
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
  /** 有序已选行（reorderable）的状态文案，如「已启用」「已移除」「不匹配」。 */
  selectedStatus?: string;
  selectedTone?: 'muted' | 'warn' | 'danger';
  /** 仅出现在已选列表、不出现在候选勾选列表（已删除/格式不匹配的异常行）。 */
  hideInList?: boolean;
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
  /** 文件聚合：已选区改为有序列表，支持上移/下移/移除；默认行为不变。 */
  reorderable?: boolean;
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
        'flex min-h-14 cursor-pointer items-start gap-2.5 rounded-xs px-2 py-2 hover:bg-surface-hover',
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

const SELECTED_TONE_CLASS: Record<NonNullable<SelectorOption['selectedTone']>, string> = {
  muted: 'text-muted',
  warn: 'text-warn',
  danger: 'text-danger',
};

function selectedRowName(option: SelectorOption | undefined, id: number | string): string {
  return option?.label || (typeof id === 'number' ? `资源 #${id}` : '已移除');
}

function OrderControls({
  name,
  index,
  count,
  onMove,
  onRemove,
}: {
  name: string;
  index: number;
  count: number;
  onMove: (offset: number) => void;
  onRemove: () => void;
}) {
  return (
    <span className="flex shrink-0 items-center">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`上移「${name}」`}
        title={index === 0 ? '已经是第一位' : undefined}
        disabled={index === 0}
        onClick={() => onMove(-1)}
      >
        <ArrowUp aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`下移「${name}」`}
        title={index === count - 1 ? '已经是最后一位' : undefined}
        disabled={index === count - 1}
        onClick={() => onMove(1)}
      >
        <ArrowDown aria-hidden className="size-3.5" />
      </Button>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={`移除「${name}」`}
        onClick={onRemove}
      >
        <X aria-hidden className="size-3.5" />
      </Button>
    </span>
  );
}

function SelectedOrderRow({
  option,
  id,
  index,
  count,
  showId,
  onMove,
  onRemove,
}: {
  option?: SelectorOption;
  id: number | string;
  index: number;
  count: number;
  showId: boolean;
  onMove: (offset: number) => void;
  onRemove: () => void;
}) {
  const name = selectedRowName(option, id);
  const status = option?.selectedStatus;
  const statusClass = SELECTED_TONE_CLASS[option?.selectedTone || 'muted'];
  return (
    <li className="flex min-w-0 items-center gap-1 rounded-xs border border-border-soft bg-surface-raised px-2 py-1">
      <span aria-hidden className="w-4 shrink-0 text-right font-mono text-meta text-dim">
        {index + 1}.
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-body text-text" title={name}>
            {name}
          </span>
          {idBadge(id, showId)}
        </span>
        {status ? <span className={cn('block text-meta', statusClass)}>{status}</span> : null}
      </span>
      <OrderControls name={name} index={index} count={count} onMove={onMove} onRemove={onRemove} />
    </li>
  );
}

function useOrderMove({
  selected,
  options,
  onChange,
}: {
  selected: Array<number | string>;
  options: SelectorOption[];
  onChange: (next: Array<number | string>) => void;
}) {
  const [announcement, setAnnouncement] = React.useState('');
  const move = (index: number, offset: number) => {
    const target = index + offset;
    if (target < 0 || target >= selected.length) return;
    const next = [...selected];
    [next[index], next[target]] = [next[target], next[index]];
    const name = selectedRowName(
      options.find((option) => option.id === selected[index]),
      selected[index],
    );
    setAnnouncement(`${name} 已移到第 ${target + 1} 位`);
    onChange(next);
  };
  return { announcement, move };
}

function SelectedOrderBody({
  options,
  selected,
  showId,
  testIdValue,
  onChange,
  move,
}: {
  options: SelectorOption[];
  selected: Array<number | string>;
  showId: boolean;
  testIdValue: string;
  onChange: (next: Array<number | string>) => void;
  move: (index: number, offset: number) => void;
}) {
  if (!selected.length) {
    return (
      <p
        className="rounded-xs border border-dashed border-border-soft px-2 py-3 text-meta text-muted"
        data-testid={testIdValue}
      >
        还没有选择资源；单资源也可以创建聚合。
      </p>
    );
  }
  return (
    <ol aria-label="已选资源顺序" data-testid={testIdValue} className="flex min-w-0 flex-col gap-1">
      {selected.map((id, index) => (
        <SelectedOrderRow
          key={String(id)}
          option={options.find((item) => item.id === id)}
          id={id}
          index={index}
          count={selected.length}
          showId={showId}
          onMove={(offset) => move(index, offset)}
          onRemove={() => onChange(selected.filter((item) => item !== id))}
        />
      ))}
    </ol>
  );
}

function SelectedOrderList({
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
  const { announcement, move } = useOrderMove({ selected, options, onChange });
  const testIdValue = testId ? `${testId}-selected` : 'selector-selected';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted">
        <span>已选顺序</span>
        <span role="status" aria-live="polite">
          已选 {selected.length} 个资源
        </span>
      </div>
      <SelectedOrderBody
        options={options}
        selected={selected}
        showId={showId}
        testIdValue={testIdValue}
        onChange={onChange}
        move={move}
      />
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}

function selectorToolbar({
  searchable,
  query,
  onQueryChange,
  optionCount,
  enabledOptions,
  selected,
  allSelected,
  reorderable,
  onChange,
}: {
  searchable: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  optionCount: number;
  enabledOptions: SelectorOption[];
  selected: Array<number | string>;
  allSelected: boolean;
  reorderable: boolean;
  onChange: (next: Array<number | string>) => void;
}) {
  const selectAll = () => {
    if (allSelected) return onChange([]);
    if (reorderable) {
      // 只把未选资源追加到末尾，不重排已有顺序。
      const missing = enabledOptions
        .filter((option) => !selected.includes(option.id))
        .map((option) => option.id);
      return onChange([...selected, ...missing]);
    }
    onChange(enabledOptions.map((option) => option.id));
  };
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
        disabled={!enabledOptions.length && !allSelected}
        onClick={selectAll}
      >
        {allSelected ? '全不选' : '全选可用'}
      </Button>
      <span className="text-meta text-muted">
        已选 {selected.length} / {optionCount}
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

function selectedArea({
  options,
  selected,
  showId,
  onChange,
  testId,
  reorderable,
}: Pick<
  SelectorListProps,
  'options' | 'selected' | 'showId' | 'onChange' | 'testId' | 'reorderable'
>) {
  if (!reorderable) {
    return (
      <SelectedChips
        options={options}
        selected={selected}
        showId={Boolean(showId)}
        onChange={onChange}
        testId={testId}
      />
    );
  }
  return (
    <SelectedOrderList
      options={options}
      selected={selected}
      showId={showId ?? true}
      onChange={onChange}
      testId={testId}
    />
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
  reorderable = false,
}: SelectorListProps) {
  const [query, setQuery] = React.useState('');
  // 异常已选行（已删除/不匹配）只出现在有序列表，不进入候选勾选区。
  const candidates = React.useMemo(
    () => (reorderable ? options.filter((option) => !option.hideInList) : options),
    [options, reorderable],
  );
  const filtered = React.useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return candidates;
    return candidates.filter((option) => {
      const haystack = [option.label, option.meta ?? '', String(option.id), `#${option.id}`];
      return haystack.some((value) => value.toLowerCase().includes(text));
    });
  }, [candidates, query]);
  const enabledOptions = candidates.filter((option) => !option.disabledReason);
  const allSelected =
    enabledOptions.length > 0 && enabledOptions.every((option) => selected.includes(option.id));
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={testId}>
      {selectorToolbar({
        searchable,
        query,
        onQueryChange: setQuery,
        optionCount: candidates.length,
        enabledOptions,
        selected,
        allSelected,
        reorderable,
        onChange,
      })}
      {selectedArea({ options, selected, showId, onChange, testId, reorderable })}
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
