import type { RefObject } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type { HostStatus } from '../monitor-types';
import { Button } from '@/components/ui/button';
import { PageToolbar } from '@/components/common/page-toolbar';
import { SearchInput } from '@/components/common/search-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { HOST_EXPIRY_OPTIONS, type HostExpiryFilter, type HostSort } from './hosts-model';

export interface HostsToolbarProps {
  query: string;
  group: string;
  status: HostStatus | '';
  tag: string;
  expiry: HostExpiryFilter;
  sort: HostSort | '';
  groups: string[];
  tags: string[];
  filtersActive: boolean;
  filteredTotal: number | null;
  allTotal: number | null;
  loading: boolean;
  disabled: boolean;
  refreshing: boolean;
  onCreate: () => void;
  onQueryChange: (value: string) => void;
  onGroupChange: (value: string) => void;
  onStatusChange: (value: HostStatus | '') => void;
  onTagChange: (value: string) => void;
  onExpiryChange: (value: HostExpiryFilter) => void;
  onSortChange: (value: HostSort | '') => void;
  onClearFilters: () => void;
  onRefresh: () => void;
  createButtonRef?: RefObject<HTMLButtonElement | null>;
}

type FilterOption = { value: string; label: string };

interface FilterSelectProps {
  label: string;
  value: string;
  options: FilterOption[];
  disabled: boolean;
  onChange: (value: string) => void;
  widthClass: string;
  testId?: string;
}

const ALL_VALUE = '__all__';
const DEFAULT_SORT_VALUE = '__default__';
const TRIGGER_CLASS = 'min-w-0 w-full md:flex-none';
const GROUP_WIDTH = 'md:w-[150px]';
const STATUS_WIDTH = 'md:w-[130px]';
const TAG_WIDTH = 'md:w-[140px]';
const EXPIRY_WIDTH = 'md:w-[140px]';
const SORT_WIDTH = 'md:w-[150px]';

function FilterSelect({
  label,
  value,
  options,
  disabled,
  onChange,
  widthClass,
  testId,
}: FilterSelectProps) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        aria-label={label}
        data-testid={testId}
        className={cn(TRIGGER_CLASS, widthClass)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function GroupSelect({
  value,
  groups,
  disabled,
  onChange,
}: {
  value: string;
  groups: string[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const options: FilterOption[] = [
    { value: ALL_VALUE, label: '全部分组' },
    { value: '__none__', label: '未分组' },
    ...groups.map((group) => ({ value: group, label: group })),
  ];
  return (
    <FilterSelect
      label="分组"
      testId="hosts-filter-group"
      value={value || ALL_VALUE}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next === ALL_VALUE ? '' : next)}
      widthClass={GROUP_WIDTH}
    />
  );
}

function StatusSelect({
  value,
  disabled,
  onChange,
}: {
  value: HostStatus | '';
  disabled: boolean;
  onChange: (value: HostStatus | '') => void;
}) {
  const options: FilterOption[] = [
    { value: ALL_VALUE, label: '全部状态' },
    { value: 'online', label: '在线' },
    { value: 'offline', label: '离线' },
    { value: 'pending', label: '待接入' },
  ];
  return (
    <FilterSelect
      label="状态"
      testId="hosts-filter-status"
      value={value || ALL_VALUE}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next === ALL_VALUE ? '' : (next as HostStatus))}
      widthClass={STATUS_WIDTH}
    />
  );
}

function TagSelect({
  value,
  tags,
  disabled,
  onChange,
}: {
  value: string;
  tags: string[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const all: FilterOption = { value: ALL_VALUE, label: '全部标签' };
  const active: FilterOption[] = value && !tags.includes(value) ? [{ value, label: value }] : [];
  const options: FilterOption[] = [
    all,
    ...active,
    ...tags.map((tag) => ({ value: tag, label: tag })),
  ];
  const unavailable = tags.length === 0 && !value;
  return (
    <FilterSelect
      label="标签"
      testId="hosts-filter-tag"
      value={value || ALL_VALUE}
      options={options}
      disabled={disabled || unavailable}
      onChange={(next) => onChange(next === ALL_VALUE ? '' : next)}
      widthClass={TAG_WIDTH}
    />
  );
}

function ExpirySelect({
  value,
  disabled,
  onChange,
}: {
  value: HostExpiryFilter;
  disabled: boolean;
  onChange: (value: HostExpiryFilter) => void;
}) {
  const options: FilterOption[] = HOST_EXPIRY_OPTIONS.map((option) => ({
    value: option.value || ALL_VALUE,
    label: option.label,
  }));
  return (
    <FilterSelect
      label="到期"
      testId="hosts-filter-expiry"
      value={value || ALL_VALUE}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next === ALL_VALUE ? '' : (next as HostExpiryFilter))}
      widthClass={EXPIRY_WIDTH}
    />
  );
}

function SortSelect({
  value,
  disabled,
  onChange,
}: {
  value: HostSort | '';
  disabled: boolean;
  onChange: (value: HostSort | '') => void;
}) {
  const options: FilterOption[] = [
    { value: DEFAULT_SORT_VALUE, label: '默认排序' },
    { value: 'name', label: '名称' },
    { value: 'cpu', label: 'CPU 降序' },
    { value: 'memory', label: '内存降序' },
    { value: 'lastReport', label: '最近上报' },
  ];
  return (
    <FilterSelect
      label="排序"
      testId="hosts-filter-sort"
      value={value || DEFAULT_SORT_VALUE}
      options={options}
      disabled={disabled}
      onChange={(next) => onChange(next === DEFAULT_SORT_VALUE ? '' : (next as HostSort))}
      widthClass={SORT_WIDTH}
    />
  );
}

function CreateHostButton({
  buttonRef,
  onCreate,
}: {
  buttonRef?: RefObject<HTMLButtonElement | null>;
  onCreate: () => void;
}) {
  return (
    <Button
      ref={buttonRef}
      variant="primary"
      aria-label="新增主机"
      onClick={onCreate}
      className="order-2 h-10 shrink-0 gap-1.5 px-3 max-md:ml-auto max-md:size-11 max-md:px-0 md:order-last"
    >
      <Plus aria-hidden className="size-4" />
      <span className="max-md:sr-only">新增主机</span>
    </Button>
  );
}

function RefreshButton({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  return (
    <Button
      variant="secondary"
      aria-label="刷新"
      onClick={onRefresh}
      loading={refreshing}
      loadingLabel="刷新"
      className="min-w-0 gap-1.5 max-md:h-11 max-md:w-full md:shrink-0"
    >
      <RefreshCw aria-hidden className="size-4" />
      <span className="max-md:sr-only">刷新</span>
    </Button>
  );
}

interface HostsFilterGridProps {
  group: string;
  status: HostStatus | '';
  tag: string;
  expiry: HostExpiryFilter;
  sort: HostSort | '';
  groups: string[];
  tags: string[];
  disabled: boolean;
  refreshing: boolean;
  onGroupChange: (value: string) => void;
  onStatusChange: (value: HostStatus | '') => void;
  onTagChange: (value: string) => void;
  onExpiryChange: (value: HostExpiryFilter) => void;
  onSortChange: (value: HostSort | '') => void;
  onRefresh: () => void;
}

function HostsFilterGrid({
  group,
  status,
  tag,
  expiry,
  sort,
  groups,
  tags,
  disabled,
  refreshing,
  onGroupChange,
  onStatusChange,
  onTagChange,
  onExpiryChange,
  onSortChange,
  onRefresh,
}: HostsFilterGridProps) {
  return (
    <div className="order-3 grid w-full grid-cols-2 gap-2 md:order-none md:flex md:w-auto md:flex-1 md:flex-wrap md:items-center md:gap-2">
      <fieldset className="contents" disabled={disabled}>
        <GroupSelect value={group} groups={groups} disabled={disabled} onChange={onGroupChange} />
        <StatusSelect value={status} disabled={disabled} onChange={onStatusChange} />
        <TagSelect value={tag} tags={tags} disabled={disabled} onChange={onTagChange} />
        <ExpirySelect value={expiry} disabled={disabled} onChange={onExpiryChange} />
        <SortSelect value={sort} disabled={disabled} onChange={onSortChange} />
      </fieldset>
      <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
    </div>
  );
}

function resultCountText({
  filtersActive,
  filteredTotal,
  allTotal,
  loading,
}: {
  filtersActive: boolean;
  filteredTotal: number | null;
  allTotal: number | null;
  loading: boolean;
}): string {
  if (loading) return '加载中…';
  if (allTotal === null) return '—';
  if (!filtersActive) return `共 ${formatNumber(allTotal)} 台`;
  if (filteredTotal === null) return `匹配 — 台（全部 ${formatNumber(allTotal)} 台）`;
  return `匹配 ${formatNumber(filteredTotal)} 台（全部 ${formatNumber(allTotal)} 台）`;
}

function HostsCountRow({
  filtersActive,
  filteredTotal,
  allTotal,
  loading,
  onClearFilters,
}: {
  filtersActive: boolean;
  filteredTotal: number | null;
  allTotal: number | null;
  loading: boolean;
  onClearFilters: () => void;
}) {
  return (
    <div className="order-4 flex w-full flex-wrap items-center justify-end gap-2 md:order-none md:ml-auto md:w-auto">
      <span
        data-testid="hosts-result-count"
        aria-live="polite"
        className="text-hint text-dim tabular-nums"
      >
        {resultCountText({ filtersActive, filteredTotal, allTotal, loading })}
      </span>
      {filtersActive ? (
        <Button
          variant="secondary"
          size="sm"
          data-testid="hosts-clear-filters"
          onClick={onClearFilters}
          className="min-h-10"
        >
          清除筛选
        </Button>
      ) : null}
    </div>
  );
}

/** 主机工具条：搜索 / 分组 / 状态 / 标签 / 到期 / 排序 / 刷新 / 计数与清除；最右「+ 新增主机」。 */
export function HostsToolbar(props: HostsToolbarProps) {
  const { query, disabled, refreshing, createButtonRef } = props;
  return (
    <PageToolbar
      ariaLabel="主机筛选与排序"
      className="mb-0 flex-row flex-wrap items-center gap-2 p-4"
    >
      <fieldset className="contents" disabled={disabled}>
        <SearchInput
          id="hosts-search-input"
          value={query}
          onChange={props.onQueryChange}
          label="搜索主机"
          placeholder="搜索名称、分组、IP 或标签"
          className="order-1 min-w-[180px] flex-1 md:order-none md:max-w-[380px]"
        />
      </fieldset>
      <CreateHostButton buttonRef={createButtonRef} onCreate={props.onCreate} />
      <HostsFilterGrid
        group={props.group}
        status={props.status}
        tag={props.tag}
        expiry={props.expiry}
        sort={props.sort}
        groups={props.groups}
        tags={props.tags}
        disabled={disabled}
        refreshing={refreshing}
        onGroupChange={props.onGroupChange}
        onStatusChange={props.onStatusChange}
        onTagChange={props.onTagChange}
        onExpiryChange={props.onExpiryChange}
        onSortChange={props.onSortChange}
        onRefresh={props.onRefresh}
      />
      <HostsCountRow
        filtersActive={props.filtersActive}
        filteredTotal={props.filteredTotal}
        allTotal={props.allTotal}
        loading={props.loading}
        onClearFilters={props.onClearFilters}
      />
    </PageToolbar>
  );
}
