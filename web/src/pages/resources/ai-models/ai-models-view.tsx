/*
 * AI 模型列表页（#/ai-models）：一张卡/一行 = 一个 AI 集群（上游连接 + 模型）。
 * 类型/状态/搜索/分页均由服务端执行；URL（q/model/enabled/view/page）是事实源；
 * 统计与 chips 计数取服务端 meta.stats。
 */
import { useMemo, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { FilterChip } from '@/components/common/filter-bar';
import { ListPagination } from '@/components/common/list-pagination';
import { StatStrip } from '@/components/common/page-toolbar';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import { SearchInput } from '@/components/common/search-input';
import { useMediaQuery } from '@/hooks/use-ui';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { FilterCounts } from '@/lib/resource-type-filters';
import { formatNumber } from '@/lib/format';
import type { ResourceCardHandlers } from '../list/resource-card';
import { AI_MODEL_TYPES, AI_MODEL_TYPE_LABELS, type ResourceView } from '../list/constants';
import { ResourceCreateAction } from '../list/resource-create-action';
import { ResourceListShell } from '../list/resource-list-shell';
import type { ResourceListPagination } from '../list/resource-list-types';
import {
  buildAiEnabledCounts,
  buildAiTypeCounts,
  type ResourceListStats,
} from '../list/resource-counts';
import type { AiEnabledFilter, AiTypeFilter } from '../list/resource-filters';
import { isNarrowedFilterState } from '../list/resource-filters';
import { AiClustersGrid, AiClustersLoading } from './ai-cluster-card';
import { AiClustersTable, ClusterViewToggle } from './ai-clusters-table';
import { aiClusterResources, hasActiveAiFilters } from './ai-cluster-filters';
import { aiClusterStatItems } from './ai-cluster-stats';
import { NewAiClusterDialog } from './new-ai-cluster-dialog';

export interface AiModelsViewProps {
  /** 当前页 AI 模型资源（服务端已按 q/model/enabled 过滤）。 */
  resources: ResourceSummary[];
  /** 类型导航计数（资源/订阅/MCP）；数据未就绪的段为 `—`。 */
  counts: FilterCounts;
  /** 服务端资源全量统计（meta.stats）。 */
  stats: ResourceListStats | null;
  pagination: ResourceListPagination | null;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  handlers: ResourceCardHandlers;
  typeFilter: AiTypeFilter;
  enabledFilter: AiEnabledFilter;
  query: string;
  onTypeFilterChange: (value: AiTypeFilter) => void;
  onEnabledFilterChange: (value: AiEnabledFilter) => void;
  onQueryChange: (value: string) => void;
  onClearFilters: () => void;
  view: ResourceView;
  onViewChange: (view: ResourceView) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  onPageChange: (page: number) => void;
}

const AI_TYPE_CHIP_TITLE = '按模型资源计数，含停用模型';

interface ChipOption<T extends string> {
  value: T;
  label: string;
  testId: string;
}

const TYPE_OPTIONS: readonly ChipOption<AiTypeFilter>[] = [
  { value: 'all', label: '全部类型', testId: 'filter-ai-type-all' },
  ...AI_MODEL_TYPES.map((type) => ({
    value: type,
    label: AI_MODEL_TYPE_LABELS[type]?.short || type,
    testId: `filter-ai-type-${type}`,
  })),
];

const ENABLED_OPTIONS: readonly ChipOption<AiEnabledFilter>[] = [
  { value: 'all', label: '全部状态', testId: 'filter-ai-enabled-all' },
  { value: 'on', label: '启用', testId: 'filter-ai-enabled-on' },
  { value: 'off', label: '停用', testId: 'filter-ai-enabled-off' },
];

function FilterChipGroup<T extends string>({
  label,
  options,
  value,
  counts,
  title,
  countDimmed,
  onChange,
}: {
  label: string;
  options: readonly ChipOption<T>[];
  value: T;
  counts: Record<T, number | string>;
  title: string;
  countDimmed?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className="sd-scroll-x -mx-1 overflow-x-auto px-1" role="group" aria-label={label}>
      <div className="flex w-max items-center gap-2">
        {options.map((option) => (
          <FilterChip
            key={option.value}
            active={value === option.value}
            count={counts[option.value]}
            title={title}
            countDimmed={countDimmed}
            onClick={() => onChange(option.value)}
            testId={option.testId}
          >
            {option.label}
          </FilterChip>
        ))}
      </div>
    </div>
  );
}

function AiFilters({
  typeFilter,
  typeCounts,
  enabledFilter,
  enabledCounts,
  countDimmed,
  onTypeFilterChange,
  onEnabledFilterChange,
}: {
  typeFilter: AiTypeFilter;
  typeCounts: Record<AiTypeFilter, number | string>;
  enabledFilter: AiEnabledFilter;
  enabledCounts: Record<AiEnabledFilter, number | string>;
  countDimmed?: boolean;
  onTypeFilterChange: (value: AiTypeFilter) => void;
  onEnabledFilterChange: (value: AiEnabledFilter) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
      <FilterChipGroup
        label="模型类型筛选"
        options={TYPE_OPTIONS}
        value={typeFilter}
        counts={typeCounts}
        title={AI_TYPE_CHIP_TITLE}
        countDimmed={countDimmed}
        onChange={onTypeFilterChange}
      />
      <FilterChipGroup
        label="启用状态筛选"
        options={ENABLED_OPTIONS}
        value={enabledFilter}
        counts={enabledCounts}
        title="按启用状态"
        countDimmed={countDimmed}
        onChange={onEnabledFilterChange}
      />
    </div>
  );
}

/** 结果数措辞（裁决二）：缩窄态用「匹配 N 个模型」区分口径；加载中/不可用不变。 */
function aiResultCountText(
  loading: boolean,
  resultCount: number | null,
  narrowed: boolean,
): string {
  if (loading) return '加载中…';
  if (resultCount === null) return '—';
  return narrowed
    ? `匹配 ${formatNumber(resultCount)} 个模型`
    : `共 ${formatNumber(resultCount)} 个模型`;
}

function AiToolbarActions({
  view,
  onViewChange,
  refreshing,
  onRefresh,
  onCreate,
}: {
  view: ResourceView;
  onViewChange: (view: ResourceView) => void;
  refreshing: boolean;
  onRefresh: () => void;
  onCreate: () => void;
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
      <ClusterViewToggle view={view} onChange={onViewChange} />
      <ResourceCreateAction onClick={onCreate} label="新建 AI 模型" />
    </div>
  );
}

function ToolbarSearchRow({
  query,
  resultCount,
  loading,
  narrowed,
  view,
  refreshing,
  onQueryChange,
  onViewChange,
  onRefresh,
  onCreate,
}: {
  query: string;
  resultCount: number | null;
  loading: boolean;
  narrowed: boolean;
  view: ResourceView;
  refreshing: boolean;
  onQueryChange: (value: string) => void;
  onViewChange: (view: ResourceView) => void;
  onRefresh: () => void;
  onCreate: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <SearchInput
        id="ai-cluster-search"
        value={query}
        onChange={onQueryChange}
        debounceMs={200}
        placeholder="搜索名称、接口地址、上游模型或对外名"
        label="搜索 AI 模型"
        className="max-w-[380px]"
      />
      <span
        className="text-meta text-muted"
        aria-live="polite"
        data-testid="ai-models-result-count"
      >
        {aiResultCountText(loading, resultCount, narrowed)}
      </span>
      <AiToolbarActions
        view={view}
        onViewChange={onViewChange}
        refreshing={refreshing}
        onRefresh={onRefresh}
        onCreate={onCreate}
      />
    </div>
  );
}

function AiEmptyState({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  if (!filtered) {
    return (
      <EmptyState
        title="还没有 AI 模型。"
        description="点击右上角 + 新建 AI 模型，配置上游地址与密钥。"
      />
    );
  }
  return (
    <EmptyState
      title="没有匹配的结果。"
      description="换个关键词，或清除类型/状态筛选。"
      primary={
        <Button
          size="sm"
          variant="secondary"
          onClick={onClear}
          data-testid="action-clear-ai-filters"
        >
          清除筛选
        </Button>
      }
    />
  );
}

function clusterPagination(
  pagination: ResourceListPagination | null,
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

function clusterListBody({
  clusters,
  filtered,
  loading,
  error,
  view,
  desktop,
  handlers,
  query,
  pagination,
  onClear,
  onRetry,
  onPageChange,
}: {
  clusters: ResourceSummary[];
  filtered: boolean;
  loading: boolean;
  error: unknown;
  view: ResourceView;
  desktop: boolean;
  handlers: ResourceCardHandlers;
  query: string;
  pagination: ResourceListPagination | null;
  onClear: () => void;
  onRetry: () => void;
  onPageChange: (page: number) => void;
}): ReactNode {
  if (loading) return <AiClustersLoading view={view === 'table' && desktop ? 'table' : 'grid'} />;
  if (error) {
    return (
      <div data-testid="state-error">
        <ErrorState title="AI 模型加载失败" error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!clusters.length) {
    return (
      <div data-testid="state-empty">
        <AiEmptyState filtered={filtered} onClear={onClear} />
      </div>
    );
  }
  const list =
    view === 'table' && desktop ? (
      <AiClustersTable clusters={clusters} handlers={handlers} />
    ) : (
      <AiClustersGrid clusters={clusters} handlers={handlers} query={query} />
    );
  return (
    <>
      {list}
      {clusterPagination(pagination, onPageChange)}
    </>
  );
}

function useAiModelsState(props: AiModelsViewProps) {
  const [newOpen, setNewOpen] = useState(false);
  const desktop = useMediaQuery('(min-width: 900px)');
  const clusters = useMemo(() => aiClusterResources(props.resources), [props.resources]);
  const typeCounts = useMemo(() => buildAiTypeCounts(props.stats), [props.stats]);
  const enabledCounts = useMemo(() => buildAiEnabledCounts(props.stats), [props.stats]);
  const filtered = hasActiveAiFilters({
    type: props.typeFilter,
    enabled: props.enabledFilter,
    query: props.query,
  });
  // 缩窄态（裁决二）：AI 页子筛选 = 类型/启用状态/搜索词；tab 计数弱化 +「匹配 N 个模型」。
  const narrowed = isNarrowedFilterState({
    query: props.query,
    filter: 'ai_model',
    aiType: props.typeFilter,
    aiEnabled: props.enabledFilter,
  });
  return { newOpen, setNewOpen, desktop, clusters, typeCounts, enabledCounts, filtered, narrowed };
}

function aiModelsNav(props: AiModelsViewProps, narrowed: boolean) {
  return (
    <ResourceTypeNav
      active="ai_model"
      counts={props.counts}
      countDimmed={narrowed}
      allHint="不含代理订阅与 MCP"
    />
  );
}

function aiModelsFilters(props: AiModelsViewProps, state: ReturnType<typeof useAiModelsState>) {
  return (
    <AiFilters
      typeFilter={props.typeFilter}
      typeCounts={state.typeCounts}
      enabledFilter={props.enabledFilter}
      enabledCounts={state.enabledCounts}
      countDimmed={state.narrowed}
      onTypeFilterChange={props.onTypeFilterChange}
      onEnabledFilterChange={props.onEnabledFilterChange}
    />
  );
}

function aiModelsToolbar(props: AiModelsViewProps, narrowed: boolean, onCreate: () => void) {
  return (
    <ToolbarSearchRow
      query={props.query}
      resultCount={props.pagination ? props.pagination.total : null}
      loading={props.loading}
      narrowed={narrowed}
      view={props.view}
      refreshing={Boolean(props.refreshing) || props.loading}
      onQueryChange={props.onQueryChange}
      onViewChange={props.onViewChange}
      onRefresh={props.onRefresh ?? props.onRetry}
      onCreate={onCreate}
    />
  );
}

export function AiModelsView(props: AiModelsViewProps) {
  const state = useAiModelsState(props);
  const openCreate = () => state.setNewOpen(true);
  const sourceState = props.loading ? 'loading' : props.error ? 'error' : 'ready';
  return (
    <>
      <ResourceListShell
        testId="ai-models-view"
        title="AI 模型"
        stats={<StatStrip items={aiClusterStatItems(props.stats, sourceState)} />}
        nav={aiModelsNav(props, state.narrowed)}
        toolbarFill
        filters={aiModelsFilters(props, state)}
        toolbar={aiModelsToolbar(props, state.narrowed, openCreate)}
      >
        {clusterListBody({
          clusters: state.clusters,
          filtered: state.filtered,
          loading: props.loading,
          error: props.error,
          view: props.view,
          desktop: state.desktop,
          handlers: props.handlers,
          query: props.query,
          pagination: props.pagination,
          onClear: props.onClearFilters,
          onRetry: props.onRetry,
          onPageChange: props.onPageChange,
        })}
      </ResourceListShell>
      <NewAiClusterDialog open={state.newOpen} onOpenChange={state.setNewOpen} />
    </>
  );
}
