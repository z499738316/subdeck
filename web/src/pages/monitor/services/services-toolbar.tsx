import type { ReactNode, Ref } from 'react';
import { CalendarClock, Link2, Loader2, Plus, RefreshCw } from 'lucide-react';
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
  monitorsLoading?: boolean;
  monitorsLoadFailed?: boolean;
  onQuery: (value: string) => void;
  onGroup: (value: string) => void;
  onStatus: (value: string) => void;
  onSort: (value: MonitorSort) => void;
  onRefresh: () => void;
  onStatusPage: () => void;
  onStatusEvents: () => void;
  onCreate: () => void;
  createButtonRef?: Ref<HTMLButtonElement>;
}

function ToolbarIconButton({
  label,
  testId,
  orderClass,
  onClick,
  children,
  primary = false,
  disabled = false,
  title,
  buttonRef,
}: {
  label: string;
  testId: string;
  orderClass: string;
  onClick: () => void;
  children: ReactNode;
  primary?: boolean;
  disabled?: boolean;
  title?: string;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      ref={buttonRef}
      variant={primary ? 'primary' : 'secondary'}
      className={`h-10 shrink-0 px-3 max-[719px]:size-11 max-[719px]:px-0 ${orderClass}`}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={label}
      data-testid={testId}
    >
      {children}
      <span className="max-[719px]:sr-only">{label}</span>
    </Button>
  );
}

function ToolbarSearchInput({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <SearchInput
      label="搜索监控"
      placeholder="搜索名称或分组"
      value={value}
      onChange={onChange}
      className={cn(
        'min-w-0 flex-1 min-[720px]:order-1',
        disabled && 'pointer-events-none opacity-50',
      )}
    />
  );
}

type SearchActionsProps = Pick<
  ServicesToolbarProps,
  | 'filters'
  | 'filtersDisabled'
  | 'createDisabled'
  | 'monitorsLoading'
  | 'monitorsLoadFailed'
  | 'onQuery'
  | 'onStatusPage'
  | 'onStatusEvents'
  | 'onCreate'
  | 'createButtonRef'
>;

function eventButtonState(monitorsLoading: boolean, monitorsLoadFailed: boolean) {
  const disabled = monitorsLoading || monitorsLoadFailed;
  const title = monitorsLoadFailed
    ? '监控列表读取失败'
    : monitorsLoading
      ? '监控列表加载中'
      : undefined;
  return { disabled, title };
}

function SearchActions({
  filters,
  filtersDisabled,
  createDisabled,
  monitorsLoading = false,
  monitorsLoadFailed = false,
  onQuery,
  onStatusPage,
  onStatusEvents,
  onCreate,
  createButtonRef,
}: SearchActionsProps) {
  const { disabled: eventsDisabled, title: eventsTitle } = eventButtonState(
    monitorsLoading,
    monitorsLoadFailed,
  );
  return (
    <div className="flex w-full min-w-0 items-center gap-2 min-[720px]:contents">
      <ToolbarSearchInput value={filters.q} disabled={filtersDisabled} onChange={onQuery} />
      <ToolbarIconButton
        label="事件与维护"
        testId="action-status-events"
        orderClass="min-[720px]:order-5"
        onClick={onStatusEvents}
        disabled={eventsDisabled}
        title={eventsTitle}
      >
        <CalendarClock aria-hidden className="size-4" />
      </ToolbarIconButton>
      <ToolbarIconButton
        label="状态页设置"
        testId="action-status-page"
        orderClass="min-[720px]:order-6"
        onClick={onStatusPage}
      >
        <Link2 aria-hidden className="size-4" />
      </ToolbarIconButton>
      <ToolbarIconButton
        label="新增监控"
        testId="action-create-monitor"
        orderClass="min-[720px]:order-8"
        onClick={onCreate}
        primary
        disabled={createDisabled}
        title={createDisabled ? '最多 50 个监控项' : undefined}
        buttonRef={createButtonRef ?? undefined}
      >
        <Plus aria-hidden className="size-4" />
      </ToolbarIconButton>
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

function ResultCount({ total, visibleCount }: { total: number; visibleCount: number }) {
  return (
    <span
      data-testid="services-result-count"
      aria-live="polite"
      className="ml-auto w-full text-right text-meta text-dim min-[720px]:order-5 min-[720px]:w-auto"
    >
      可见 {visibleCount} / 总数 {total} 个
    </span>
  );
}

/** 服务 tab 工具条（02-ui §6.4）：搜索/分组/状态/排序/结果数/状态页设置/刷新/新增。 */
export function ServicesToolbar(props: ServicesToolbarProps) {
  const {
    filters,
    groups,
    total,
    visibleCount,
    filtersDisabled,
    refreshing,
    createDisabled,
    monitorsLoading = false,
    monitorsLoadFailed = false,
    onQuery,
    onGroup,
    onStatus,
    onSort,
    onRefresh,
    onStatusPage,
    onStatusEvents,
    onCreate,
    createButtonRef,
  } = props;
  const filtering = Boolean(filters.q || filters.group || filters.status);
  const searchProps = {
    filters,
    filtersDisabled,
    createDisabled,
    monitorsLoading,
    monitorsLoadFailed,
    onQuery,
    onStatusPage,
    onStatusEvents,
    onCreate,
    createButtonRef,
  };
  const filterProps = {
    filters,
    groups,
    filtersDisabled,
    refreshing,
    onGroup,
    onStatus,
    onSort,
    onRefresh,
  };
  return (
    <PageToolbar
      ariaLabel="服务监控筛选与排序"
      className="min-[720px]:flex-row min-[720px]:flex-wrap"
    >
      <SearchActions {...searchProps} />
      <FilterControls {...filterProps} />
      {filtering ? <ResultCount total={total} visibleCount={visibleCount} /> : null}
    </PageToolbar>
  );
}
