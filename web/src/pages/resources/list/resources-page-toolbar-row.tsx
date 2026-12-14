import { LayoutGrid, RefreshCw, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/common/search-input';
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

/** 固定 pageSize=200：超过时只提示并可搜索，不新增分页控件。 */
function TruncatedNote({ total }: { total?: number | null }) {
  if (!total) return null;
  return (
    <span className="text-meta text-dim" data-testid="resources-truncated-note">
      仅显示前 200 条（共 {total} 条），可用搜索缩小范围
    </span>
  );
}

export function ResourcesToolbarRow({
  filter,
  query,
  onQueryChange,
  view,
  onViewChange,
  resultCount,
  truncatedTotal,
  loading,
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
  resultCount: number;
  /** 资源总数超过已加载条数时给出说明（固定 pageSize=200，不新增控件）。 */
  truncatedTotal?: number | null;
  loading: boolean;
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
      <span className="text-meta text-muted" aria-live="polite">
        {loading ? '加载中…' : `${resultCount} 个结果`}
      </span>
      <TruncatedNote total={truncatedTotal} />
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
    </div>
  );
}
