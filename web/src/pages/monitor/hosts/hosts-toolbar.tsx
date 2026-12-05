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
import type { HostSort } from './hosts-model';

const ALL_GROUPS = '__all__';

export interface HostsToolbarProps {
  query: string;
  group: string;
  status: HostStatus | '';
  sort: HostSort | '';
  groups: string[];
  filtersActive: boolean;
  visibleCount: number;
  totalCount: number;
  disabled: boolean;
  refreshing: boolean;
  onCreate: () => void;
  onQueryChange: (value: string) => void;
  onGroupChange: (value: string) => void;
  onStatusChange: (value: HostStatus | '') => void;
  onSortChange: (value: HostSort | '') => void;
  onRefresh: () => void;
  createButtonRef?: RefObject<HTMLButtonElement | null>;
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
      value={value || ALL_GROUPS}
      onValueChange={(next) => onChange(next === ALL_GROUPS ? '' : next)}
      disabled={disabled}
    >
      <SelectTrigger aria-label="分组" className="min-w-0 flex-1 md:w-[150px] md:flex-none">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_GROUPS}>全部分组</SelectItem>
        <SelectItem value="__none__">未分组</SelectItem>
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
  value: HostStatus | '';
  disabled: boolean;
  onChange: (value: HostStatus | '') => void;
}) {
  return (
    <Select
      value={value || '__all__'}
      onValueChange={(next) => onChange(next === '__all__' ? '' : (next as HostStatus))}
      disabled={disabled}
    >
      <SelectTrigger aria-label="状态" className="min-w-0 flex-1 md:w-[130px] md:flex-none">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__all__">全部状态</SelectItem>
        <SelectItem value="online">在线</SelectItem>
        <SelectItem value="offline">离线</SelectItem>
        <SelectItem value="pending">待接入</SelectItem>
      </SelectContent>
    </Select>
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
  return (
    <Select
      value={value || '__default__'}
      onValueChange={(next) => onChange(next === '__default__' ? '' : (next as HostSort))}
      disabled={disabled}
    >
      <SelectTrigger aria-label="排序" className="min-w-0 flex-1 md:w-[150px] md:flex-none">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__default__">默认排序</SelectItem>
        <SelectItem value="name">名称</SelectItem>
        <SelectItem value="cpu">CPU 降序</SelectItem>
        <SelectItem value="memory">内存降序</SelectItem>
        <SelectItem value="lastReport">最近上报</SelectItem>
      </SelectContent>
    </Select>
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
      className="order-2 shrink-0 gap-1.5 md:order-2 max-md:size-11 max-md:p-0"
    >
      <RefreshCw aria-hidden className="size-4" />
      <span className="max-md:sr-only">刷新</span>
    </Button>
  );
}

/** 主机工具条：搜索 / 分组 / 状态 / 排序 / 结果数 / 刷新；最右「+ 新增主机」。 */
export function HostsToolbar({
  query,
  group,
  status,
  sort,
  groups,
  filtersActive,
  visibleCount,
  totalCount,
  disabled,
  refreshing,
  onCreate,
  onQueryChange,
  onGroupChange,
  onStatusChange,
  onSortChange,
  onRefresh,
  createButtonRef,
}: HostsToolbarProps) {
  return (
    <PageToolbar
      ariaLabel="主机筛选与排序"
      className="mb-0 flex-row flex-wrap items-center gap-2 p-4"
    >
      <fieldset className="contents" disabled={disabled}>
        <SearchInput
          value={query}
          onChange={onQueryChange}
          label="搜索主机"
          placeholder="搜索名称、分组或 IP"
          className="order-1 min-w-[180px] flex-1 md:order-none md:max-w-[380px]"
        />
      </fieldset>
      <CreateHostButton buttonRef={createButtonRef} onCreate={onCreate} />
      <div className="order-3 flex w-full flex-wrap items-center gap-2 md:order-none md:w-auto md:flex-1">
        <GroupSelect value={group} groups={groups} disabled={disabled} onChange={onGroupChange} />
        <StatusSelect value={status} disabled={disabled} onChange={onStatusChange} />
        <SortSelect value={sort} disabled={disabled} onChange={onSortChange} />
        <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
        {filtersActive ? (
          <span
            aria-live="polite"
            className="order-3 w-full text-right text-hint text-dim md:order-1 md:w-auto md:flex-1"
          >
            可见 {visibleCount} / 总数 {totalCount} 台
          </span>
        ) : null}
      </div>
    </PageToolbar>
  );
}
