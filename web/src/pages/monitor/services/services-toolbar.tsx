import type { Ref } from 'react';
import { Link2, Loader2, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PageToolbar } from '@/components/common/page-toolbar';
import { SearchInput } from '@/components/common/search-input';
import type { MonitorStatus } from '../monitor-types';
import { cn } from '@/lib/utils';
import type { MonitorSort } from './services-model';
import { GROUP_NONE, MONITOR_STATUSES, monitorStatusLabel } from './services-model';
import type { ServicesFilters } from './services-url-state';

const ALL = '__all__';

const SORT_OPTIONS: { value: MonitorSort; label: string }[] = [
  { value: 'default', label: '默认排序' },
  { value: 'name', label: '名称' },
  { value: 'lastChecked', label: '最近检查' },
  { value: 'availability', label: '24h 可用率' },
];

export interface ServicesToolbarProps {
  filters: ServicesFilters;
  groups: string[];
  total: number;
  visibleCount: number;
  filtersDisabled: boolean;
  refreshing: boolean;
  createDisabled: boolean;
  onQuery: (value: string) => void;
  onGroup: (value: string) => void;
  onStatus: (value: string) => void;
  onSort: (value: MonitorSort) => void;
  onRefresh: () => void;
  onStatusPage: () => void;
  onCreate: () => void;
  createButtonRef?: Ref<HTMLButtonElement>;
}

function SearchActions({
  filters,
  filtersDisabled,
  createDisabled,
  onQuery,
  onStatusPage,
  onCreate,
  createButtonRef,
}: Pick<
  ServicesToolbarProps,
  | 'filters'
  | 'filtersDisabled'
  | 'createDisabled'
  | 'onQuery'
  | 'onStatusPage'
  | 'onCreate'
  | 'createButtonRef'
>) {
  return (
    <div className="flex w-full min-w-0 items-center gap-2 min-[720px]:contents">
      <SearchInput
        label="搜索监控"
        placeholder="搜索名称或分组"
        value={filters.q}
        onChange={onQuery}
        className={cn(
          'min-w-0 flex-1 min-[720px]:order-1',
          filtersDisabled && 'pointer-events-none opacity-50',
        )}
      />
      <Button
        variant="secondary"
        className="h-10 shrink-0 px-3 max-[719px]:size-11 max-[719px]:px-0 min-[720px]:order-6"
        onClick={onStatusPage}
        aria-label="状态页设置"
        data-testid="action-status-page"
      >
        <Link2 aria-hidden className="size-4" />
        <span className="max-[719px]:sr-only">状态页设置</span>
      </Button>
      <Button
        ref={createButtonRef}
        variant="primary"
        className="h-10 shrink-0 px-3 max-[719px]:size-11 max-[719px]:px-0 min-[720px]:order-8"
        onClick={onCreate}
        disabled={createDisabled}
        title={createDisabled ? '最多 50 个监控项' : undefined}
        aria-label="新增监控"
        data-testid="action-create-monitor"
      >
        <Plus aria-hidden className="size-4" />
        <span className="max-[719px]:sr-only">新增监控</span>
      </Button>
    </div>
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
  return (
    <Select
      value={value || ALL}
      onValueChange={(next) => onChange(next === ALL ? '' : next)}
      disabled={disabled}
    >
      <SelectTrigger
        aria-label="分组"
        className="min-w-0 flex-1 min-[720px]:order-2 min-[720px]:w-[150px] min-[720px]:flex-none"
      >
        <SelectValue placeholder="全部分组" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>全部分组</SelectItem>
        <SelectItem value={GROUP_NONE}>未分组</SelectItem>
        {groups.map((group) => (
          <SelectItem key={group} value={group}>
            {group}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function StatusSelect({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value || ALL}
      onValueChange={(next) => onChange(next === ALL ? '' : next)}
      disabled={disabled}
    >
      <SelectTrigger
        aria-label="状态"
        className="min-w-0 flex-1 min-[720px]:order-3 min-[720px]:w-[130px] min-[720px]:flex-none"
      >
        <SelectValue placeholder="全部状态" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>全部状态</SelectItem>
        {MONITOR_STATUSES.map((status: MonitorStatus) => (
          <SelectItem key={status} value={status}>
            {monitorStatusLabel(status)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SortSelect({
  value,
  onChange,
}: {
  value: MonitorSort;
  onChange: (value: MonitorSort) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as MonitorSort)}>
      <SelectTrigger
        aria-label="排序"
        className="min-w-0 flex-1 min-[720px]:order-4 min-[720px]:w-[140px] min-[720px]:flex-none"
      >
        <SelectValue placeholder="默认排序" />
      </SelectTrigger>
      <SelectContent>
        {SORT_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RefreshButton({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  return (
    <Button
      variant="secondary"
      className="h-10 shrink-0 px-3 max-[719px]:size-11 max-[719px]:px-0 min-[720px]:order-7"
      onClick={onRefresh}
      disabled={refreshing}
      aria-busy={refreshing || undefined}
      data-testid="action-refresh-monitors"
    >
      {refreshing ? (
        <Loader2 aria-hidden className="size-4 animate-spin" />
      ) : (
        <RefreshCw aria-hidden className="size-4" />
      )}
      <span className="max-[719px]:sr-only">刷新</span>
    </Button>
  );
}

function FilterControls({
  filters,
  groups,
  filtersDisabled,
  refreshing,
  onGroup,
  onStatus,
  onSort,
  onRefresh,
}: Pick<
  ServicesToolbarProps,
  | 'filters'
  | 'groups'
  | 'filtersDisabled'
  | 'refreshing'
  | 'onGroup'
  | 'onStatus'
  | 'onSort'
  | 'onRefresh'
>) {
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 min-[720px]:contents">
      <GroupSelect
        value={filters.group}
        groups={groups}
        disabled={filtersDisabled}
        onChange={onGroup}
      />
      <StatusSelect value={filters.status} disabled={filtersDisabled} onChange={onStatus} />
      <SortSelect value={filters.sort} onChange={onSort} />
      <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
    </div>
  );
}

/** 服务 tab 工具条（02-ui §6.4）：搜索/分组/状态/排序/结果数/状态页设置/刷新/新增。 */
export function ServicesToolbar({
  filters,
  groups,
  total,
  visibleCount,
  filtersDisabled,
  refreshing,
  createDisabled,
  onQuery,
  onGroup,
  onStatus,
  onSort,
  onRefresh,
  onStatusPage,
  onCreate,
  createButtonRef,
}: ServicesToolbarProps) {
  const filtering = Boolean(filters.q || filters.group || filters.status);

  return (
    <PageToolbar
      ariaLabel="服务监控筛选与排序"
      className="min-[720px]:flex-row min-[720px]:flex-wrap"
    >
      <SearchActions
        filters={filters}
        filtersDisabled={filtersDisabled}
        createDisabled={createDisabled}
        onQuery={onQuery}
        onStatusPage={onStatusPage}
        onCreate={onCreate}
        createButtonRef={createButtonRef}
      />
      <FilterControls
        filters={filters}
        groups={groups}
        filtersDisabled={filtersDisabled}
        refreshing={refreshing}
        onGroup={onGroup}
        onStatus={onStatus}
        onSort={onSort}
        onRefresh={onRefresh}
      />

      {filtering ? (
        <span
          data-testid="services-result-count"
          aria-live="polite"
          className="ml-auto w-full text-right text-meta text-dim min-[720px]:order-5 min-[720px]:w-auto"
        >
          可见 {visibleCount} / 总数 {total} 个
        </span>
      ) : null}
    </PageToolbar>
  );
}
