import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { RefreshFailedBanner } from '@/components/common/refresh-failed-banner';
import { ResourceCardGrid, ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { cardEntryStyle } from '@/components/common/card-entry';
import { Button } from '@/components/ui/button';
import { useMediaQuery } from '@/hooks/use-ui';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceView } from './constants';
import type { ResourceListPagination } from './resource-list-types';
import { ResourceCard, type ResourceCardHandlers } from './resource-card';
import { ResourceTable } from './resource-table';
import { AiClusterCard } from '../ai-models/ai-cluster-card';
import { hasActiveFilter, type AiTypeFilter, type FilterKey } from './resource-filters';

function filteredEmptyState({ onClear }: { onClear: () => void }) {
  return (
    <EmptyState
      compact
      title="没有匹配的结果。"
      description="换个关键词，或清除筛选与搜索条件。"
      primary={
        <Button size="sm" variant="secondary" onClick={onClear}>
          清除筛选
        </Button>
      }
    />
  );
}

/** 空态只留说明，创建入口统一在搜索行右侧的 `+`（02-ui §5.1）。 */
function noResourcesEmptyState() {
  return (
    <EmptyState
      testId="empty-state-panel"
      title="还没有资源。"
      description="点击右上角 + 新建资源。"
    />
  );
}

function ResourcesEmptyState({
  filter,
  query,
  aiType,
  onClear,
}: {
  filter: FilterKey;
  query: string;
  aiType: AiTypeFilter;
  onClear: () => void;
}) {
  const filtered = hasActiveFilter(filter, query, aiType);
  return (
    <div data-testid="state-empty">
      {filtered ? filteredEmptyState({ onClear }) : noResourcesEmptyState()}
    </div>
  );
}

function resourcesGrid({
  items,
  handlers,
  query,
}: {
  items: ResourceSummary[];
  handlers: ResourceCardHandlers;
  query: string;
}) {
  return (
    <ResourceCardGrid testId="resources-grid">
      {items.map((resource, index) =>
        resource.kind === 'ai_model' ? (
          <AiClusterCard
            key={resource.id}
            resource={resource}
            handlers={handlers}
            query={query}
            style={cardEntryStyle(index)}
          />
        ) : (
          <ResourceCard
            key={resource.id}
            resource={resource}
            handlers={handlers}
            style={cardEntryStyle(index)}
          />
        ),
      )}
    </ResourceCardGrid>
  );
}

function buildRefreshBanner(visible: boolean, onRetry: () => void) {
  if (!visible) return null;
  return (
    <RefreshFailedBanner
      message="资源刷新失败，数据可能不是最新"
      onRetry={onRetry}
      testId="resources-refresh-error"
    />
  );
}

function buildListPagination(
  pagination: ResourceListPagination | null | undefined,
  onPageChange: (page: number) => void,
) {
  if (!pagination || pagination.total <= 0) return null;
  return (
    <ListPagination
      total={pagination.total}
      page={pagination.page}
      pageSize={pagination.pageSize}
      pageCount={pagination.totalPages}
      unit="个"
      onPageChange={onPageChange}
    />
  );
}

export interface ResourcesPageListProps {
  filter: FilterKey;
  query: string;
  aiType: AiTypeFilter;
  items: ResourceSummary[];
  loading: boolean;
  error: unknown;
  refreshFailed?: boolean;
  view: ResourceView;
  handlers: ResourceCardHandlers;
  onRetry: () => void;
  onClear: () => void;
  pagination?: ResourceListPagination | null;
  onPageChange: (page: number) => void;
}

export function ResourcesPageList({
  filter,
  query,
  aiType,
  items,
  loading,
  error,
  refreshFailed = false,
  view,
  handlers,
  onRetry,
  onClear,
  pagination,
  onPageChange,
}: ResourcesPageListProps) {
  // ≥900 才提供表格视图；<900 即使深链 view=table 也强制卡片栅格（02-ui §3.4.1）。
  const desktop = useMediaQuery('(min-width: 900px)');
  const refreshBanner = buildRefreshBanner(refreshFailed, onRetry);
  if (loading) {
    return view === 'table' && desktop ? (
      <ResourceTable resources={[]} handlers={handlers} loading />
    ) : (
      <ResourceCardSkeletons />
    );
  }
  if (error) {
    return (
      <div data-testid="state-error">
        <ErrorState title="资源加载失败" error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!items.length) {
    return (
      <>
        {refreshBanner}
        <ResourcesEmptyState filter={filter} query={query} aiType={aiType} onClear={onClear} />
      </>
    );
  }
  const content =
    view === 'table' && desktop ? (
      <ResourceTable resources={items} handlers={handlers} />
    ) : (
      resourcesGrid({ items, handlers, query })
    );
  const paginationNode = buildListPagination(pagination, onPageChange);
  return (
    <>
      {refreshBanner}
      {content}
      {paginationNode}
    </>
  );
}
