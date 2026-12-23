import { LayoutGrid, RefreshCw, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/common/search-input';
import { formatNumber } from '@/lib/format';
import type { ResourceView } from './constants';
import { ResourceCreateAction } from './resource-create-action';
import { searchPlaceholder, type FilterKey } from './resource-filters';

/** 视图切换只在 ≥900 出现；<900 始终卡片栅格（02-ui §3.4.1）。图标按钮 + aria-label/title。 */
function ResourceViewToggle({
  view,
  onChange,
}: {
  view: ResourceView;
  onChange: (view: ResourceView) => void;
}) {
  return (
    <div
      className="hidden items-center gap-0.5 rounded-sm border border-border bg-surface p-0.5 lg:inline-flex"
      role="group"
      aria-label="视图切换"
    >
      <Button
        size="icon-sm"
        variant={view === 'grid' ? 'secondary' : 'ghost'}
        aria-label="卡片视图"
        title="卡片视图"
        aria-pressed={view === 'grid'}
        onClick={() => onChange('grid')}
        data-testid="view-grid"
      >
        <LayoutGrid aria-hidden className="size-3.5" />
      </Button>
      <Button
        size="icon-sm"
        variant={view === 'table' ? 'secondary' : 'ghost'}
        aria-label="表格视图"
        title="表格视图"
        aria-pressed={view === 'table'}
        onClick={() => onChange('table')}
        data-testid="view-table"
      >
        <Table2 aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

/** 结果数措辞（裁决二）：缩窄态用「匹配 N 个结果」区分口径；加载中/不可用不变。 */
function toolbarCountText(loading: boolean, resultCount: number | null, narrowed: boolean): string {
  if (loading) return '加载中…';
  if (resultCount === null) return '—';
  return narrowed
    ? `匹配 ${formatNumber(resultCount)} 个结果`
    : `共 ${formatNumber(resultCount)} 个结果`;
}

function ToolbarActions({
  view,
  onViewChange,
  refreshing,
  onRefresh,
  onCreate,
  createLabel,
}: {
  view: ResourceView;
  onViewChange: (view: ResourceView) => void;
  refreshing: boolean;
  onRefresh: () => void;
  onCreate: () => void;
  createLabel: string;
}) {
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2 max-md:w-full max-md:justify-end">
      <Button
        variant="ghost"
        size="icon-lg"
        loading={refreshing}
        aria-label="刷新"
        title="刷新"
        onClick={onRefresh}
        data-testid="action-refresh-toolbar"
      >
        {refreshing ? null : <RefreshCw aria-hidden className="size-4" />}
      </Button>
      <ResourceViewToggle view={view} onChange={onViewChange} />
      <ResourceCreateAction onClick={onCreate} label={createLabel} />
    </div>
  );
}

export function ResourcesToolbarRow({
  filter,
  query,
  onQueryChange,
  view,
  onViewChange,
  resultCount,
  loading,
  narrowed = false,
  onRefresh,
  refreshing,
  onCreate,
  createLabel,
}: {
  filter: FilterKey;
  query: string;
  onQueryChange: (value: string) => void;
  view: ResourceView;
  onViewChange: (view: ResourceView) => void;
  /** 服务端完整匹配总数；null 表示统计不可用。 */
  resultCount: number | null;
  loading: boolean;
  /** 缩窄态：结果数措辞改为「匹配 N 个结果」（裁决二）。 */
  narrowed?: boolean;
  onRefresh: () => void;
  refreshing: boolean;
  onCreate: () => void;
  createLabel: string;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <SearchInput
        id="resource-search"
        value={query}
        onChange={onQueryChange}
        placeholder={searchPlaceholder(filter)}
        label="搜索资源"
        className="max-w-[380px]"
      />
      <span
        className="text-meta text-muted"
        aria-live="polite"
        data-testid="resources-result-count"
      >
        {toolbarCountText(loading, resultCount, narrowed)}
      </span>
      <ToolbarActions
        view={view}
        onViewChange={onViewChange}
        refreshing={refreshing}
        onRefresh={onRefresh}
        onCreate={onCreate}
        createLabel={createLabel}
      />
    </div>
  );
}
