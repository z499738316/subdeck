/*
 * AI 模型列表页（#/ai-models）：一张卡/一行 = 一个 AI 集群（上游连接 + 模型）。
 * 类型/状态/搜索均为客户端过滤，URL（q/model/enabled/view）是事实源；
 * 不新增服务端查询参数，也不复用旧通用资源列表。
 */
import { useMemo, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { FilterChip } from '@/components/common/filter-bar';
import { StatStrip } from '@/components/common/page-toolbar';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import { SearchInput } from '@/components/common/search-input';
import { useMediaQuery } from '@/hooks/use-ui';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { FilterCounts } from '@/lib/resource-type-filters';
import type { ResourceCardHandlers } from '../list/resource-card';
import { AI_MODEL_TYPES, AI_MODEL_TYPE_LABELS, type ResourceView } from '../list/constants';
import { ResourceCreateAction } from '../list/resource-create-action';
import { ResourceListShell } from '../list/resource-list-shell';
import { aiTypeCounts, type AiEnabledFilter, type AiTypeFilter } from '../list/resource-filters';
import { AiClustersGrid, AiClustersLoading } from './ai-cluster-card';
import { AiClustersTable, ClusterViewToggle } from './ai-clusters-table';
import { aiClusterResources, aiEnabledCounts, filterAiClusters } from './ai-cluster-filters';
import { aiClusterStatItems } from './ai-cluster-stats';
import { NewAiClusterDialog } from './new-ai-cluster-dialog';

export interface AiModelsViewProps {
  /** 全部资源（内部只取 kind==='ai_model'）。 */
  resources: ResourceSummary[];
  /** 类型导航计数（资源/订阅/MCP）；数据未就绪的段为 `—`。 */
  counts: FilterCounts;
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
  onChange,
}: {
  label: string;
  options: readonly ChipOption<T>[];
  value: T;
  counts: Record<T, number>;
  title: string;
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
  onTypeFilterChange,
  onEnabledFilterChange,
}: {
  typeFilter: AiTypeFilter;
  typeCounts: Record<AiTypeFilter, number>;
  enabledFilter: AiEnabledFilter;
  enabledCounts: Record<AiEnabledFilter, number>;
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
        onChange={onTypeFilterChange}
      />
      <FilterChipGroup
        label="启用状态筛选"
        options={ENABLED_OPTIONS}
        value={enabledFilter}
        counts={enabledCounts}
        title="按启用状态"
        onChange={onEnabledFilterChange}
      />
    </div>
  );
}

function ToolbarSearchRow({
  query,
  resultCount,
  loading,
  view,
  refreshing,
  onQueryChange,
  onViewChange,
  onRefresh,
  onCreate,
}: {
  query: string;
  resultCount: number;
  loading: boolean;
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
      <span className="text-meta text-muted" aria-live="polite">
        {loading ? '正在加载 AI 模型' : `${resultCount} 个模型`}
      </span>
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

function clusterListBody({
  clusters,
  filtered,
  loading,
  error,
  view,
  desktop,
  handlers,
  query,
  onClear,
  onRetry,
}: {
  clusters: ResourceSummary[];
  filtered: ResourceSummary[];
  loading: boolean;
  error: unknown;
  view: ResourceView;
  desktop: boolean;
  handlers: ResourceCardHandlers;
  query: string;
  onClear: () => void;
  onRetry: () => void;
}): ReactNode {
  if (loading) return <AiClustersLoading view={view === 'table' && desktop ? 'table' : 'grid'} />;
  if (error) {
    return (
      <div data-testid="state-error">
        <ErrorState title="AI 模型加载失败" error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!clusters.length || !filtered.length) {
    return (
      <div data-testid="state-empty">
        <AiEmptyState filtered={clusters.length > 0} onClear={onClear} />
      </div>
    );
  }
  const grid = <AiClustersGrid clusters={filtered} handlers={handlers} query={query} />;
  // ≥900 才渲染表格；<900 即使深链 view=table 也只显示卡片（不产生重复 DOM）。
  if (view !== 'table' || !desktop) return grid;
  return <AiClustersTable clusters={filtered} handlers={handlers} />;
}

function useAiModelsState(props: AiModelsViewProps) {
  const [newOpen, setNewOpen] = useState(false);
  const desktop = useMediaQuery('(min-width: 900px)');
  const clusters = useMemo(() => aiClusterResources(props.resources), [props.resources]);
  const typeCounts = useMemo(() => aiTypeCounts(props.resources), [props.resources]);
  const enabledCounts = useMemo(() => aiEnabledCounts(props.resources), [props.resources]);
  const filters = {
    type: props.typeFilter,
    enabled: props.enabledFilter,
    query: props.query,
  };
  const filtered = filterAiClusters(clusters, filters);
  return { newOpen, setNewOpen, desktop, clusters, typeCounts, enabledCounts, filtered };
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
        stats={<StatStrip items={aiClusterStatItems(props.resources, sourceState)} />}
        nav={<ResourceTypeNav active="ai_model" counts={props.counts} />}
        toolbarFill
        filters={
          <AiFilters
            typeFilter={props.typeFilter}
            typeCounts={state.typeCounts}
            enabledFilter={props.enabledFilter}
            enabledCounts={state.enabledCounts}
            onTypeFilterChange={props.onTypeFilterChange}
            onEnabledFilterChange={props.onEnabledFilterChange}
          />
        }
        toolbar={
          <ToolbarSearchRow
            query={props.query}
            resultCount={state.filtered.length}
            loading={props.loading}
            view={props.view}
            refreshing={Boolean(props.refreshing) || props.loading}
            onQueryChange={props.onQueryChange}
            onViewChange={props.onViewChange}
            onRefresh={props.onRefresh ?? props.onRetry}
            onCreate={openCreate}
          />
        }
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
          onClear: props.onClearFilters,
          onRetry: props.onRetry,
        })}
      </ResourceListShell>
      <NewAiClusterDialog open={state.newOpen} onOpenChange={state.setNewOpen} />
    </>
  );
}
