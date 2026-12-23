import { lazy, Suspense, useState } from 'react';
import { LoadingState } from '@/components/common/loading-state';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useListBackState } from '@/app/use-list-back-state';
import { StatStrip } from '@/components/common/page-toolbar';
import type { ResourceSummary } from '@/lib/contracts/generated';

const McpResourcesView = lazy(async () => ({
  default: (await import('@/pages/mcp/servers/mcp-resources-view')).McpResourcesView,
}));

const AiModelsView = lazy(async () => ({
  default: (await import('@/pages/resources/ai-models/ai-models-view')).AiModelsView,
}));

import type { AvailabilityRange } from './constants';
import { ResourceTypePicker } from './resource-type-picker';
import type { ResourceCreateKey } from './resource-type-picker-items';
import { CREATE_LABELS, LIST_TITLES, createKindOf, ruleTypeOfFilter } from './resource-list-copy';
import { isNarrowedFilterState } from './resource-filters';
import { ResourceListShell } from './resource-list-shell';
import { resourceListStats } from './resource-list-stats';
import { ResourcesFilterBar } from './resources-filter-bar';
import { ResourcesPageDialogs } from './resources-page-dialogs';
import { ResourcesPageList } from './resources-page-list';
import { ResourcesToolbarRow } from './resources-page-toolbar-row';
import type { ResourceCardHandlers } from './resource-card';
import { SubscriptionsBody } from './subscriptions-page-body';
import { useResourceActions } from './use-resource-actions';
import { useResourcePageData } from './use-resource-page-data';
import { useResourcePageParams } from './use-resources-page';
import { ValidationBanner } from './validation-banner';

type ResourcePageParams = ReturnType<typeof useResourcePageParams>;
type ResourcePageData = ReturnType<typeof useResourcePageData>;

interface ResourceListBodyProps {
  params: ResourcePageParams;
  data: ResourcePageData;
  handlers: ResourceCardHandlers;
  /** 当前类型页固定创建的资源类型；「全部」不传。 */
  createKind?: ResourceSummary['kind'];
  /** 「全部」页打开类型选择；类型页直接 onCreate。 */
  onPickType?: () => void;
  onCreate: (kind: ResourceSummary['kind']) => void;
  onClear: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}

/** 缩窄态（裁决二）：搜索词非空或任一子筛选生效；决定计数弱化与「匹配 N 个结果」。 */
function pageNarrowed(params: ResourcePageParams): boolean {
  return isNarrowedFilterState({
    query: params.query,
    filter: params.filter,
    aiType: params.aiType,
    aiEnabled: params.aiEnabled,
  });
}

function resourceListFilters(params: ResourcePageParams, data: ResourcePageData) {
  return (
    <ResourcesFilterBar
      filter={params.filter}
      aiType={params.aiType}
      counts={data.counts}
      aiCounts={data.aiCounts}
      onAiTypeChange={params.setAiType}
      countDimmed={pageNarrowed(params)}
    />
  );
}

interface ResourceToolbarOptions {
  resultCount: number | null;
  onRefresh: () => void;
  refreshing: boolean;
  loading: boolean;
  onCreate: () => void;
  createLabel: string;
}

function resourceListToolbar(params: ResourcePageParams, options: ResourceToolbarOptions) {
  return (
    <ResourcesToolbarRow
      filter={params.filter}
      query={params.query}
      onQueryChange={params.setQuery}
      view={params.view}
      onViewChange={params.setView}
      resultCount={options.resultCount}
      loading={options.loading}
      narrowed={pageNarrowed(params)}
      onRefresh={options.onRefresh}
      refreshing={options.refreshing}
      onCreate={options.onCreate}
      createLabel={options.createLabel}
    />
  );
}

/** 列表主体：资源卡/表格 + 服务端翻页；统计与计数来自响应 meta/pagination。 */
function ResourceListBody({
  params,
  data,
  handlers,
  createKind = 'rules',
  onPickType,
  onCreate,
  onClear,
  onRefresh,
  refreshing,
}: ResourceListBodyProps) {
  const openCreate = onPickType ?? (() => onCreate(createKind));
  const createLabel = CREATE_LABELS[params.filter];
  const loading = data.resources.isPending || data.recoveringPage;
  return (
    <ResourceListShell
      testId="resources-view"
      title={LIST_TITLES[params.filter]}
      stats={
        <StatStrip items={resourceListStats(data.resourceStats, params.filter, data.sourceState)} />
      }
      nav={resourceListFilters(params, data)}
      toolbarFill
      toolbar={resourceListToolbar(params, {
        resultCount: data.resourceTotal,
        loading,
        onRefresh,
        refreshing,
        onCreate: openCreate,
        createLabel,
      })}
    >
      <ValidationBanner />
      <ResourcesPageList
        filter={params.filter}
        query={params.query}
        aiType={params.aiType}
        items={data.items}
        loading={loading}
        error={data.resources.isError && !data.resources.data ? data.resources.error : null}
        refreshFailed={Boolean(data.resources.data) && data.resources.isError}
        view={params.view}
        handlers={handlers}
        onRetry={() => void data.resources.refetch()}
        onClear={onClear}
        pagination={data.pagination}
        onPageChange={params.setPage}
      />
    </ResourceListShell>
  );
}

function buildHandlers(
  actions: ReturnType<typeof useResourceActions>,
  onAvailability: (resource: ResourceSummary) => void,
): ResourceCardHandlers {
  return {
    onToggle: (resource) => void actions.enable(resource),
    onDuplicate: (resource) => void actions.duplicate(resource),
    onSync: (resource) => actions.request('sync', resource),
    onDelete: (resource) => actions.request('delete', resource),
    onAvailability,
    togglingId: actions.togglingId,
    syncingId: actions.syncingId,
  };
}

/** 清除资源筛选/搜索：回到「全部」并删除 q/model/enabled/page。 */
function clearResourceFilters(navigate: ReturnType<typeof useNavigate>): void {
  navigate('/');
}

/**
 * AI 集群筛选清除：一次删除 q/model/enabled/page，留在 /ai-models（不跳回全部资源）。
 */
function useClearAiClusterFilters(): () => void {
  const [searchParams, setSearchParams] = useSearchParams();
  return () => {
    const next = new URLSearchParams(searchParams);
    next.delete('q');
    next.delete('model');
    next.delete('enabled');
    next.delete('page');
    setSearchParams(next, { replace: true });
  };
}

function useRefreshAll(data: ResourcePageData) {
  const refresh = () => {
    void data.resources.refetch();
    void data.subscriptions.refetch();
    void data.mcp.refetch();
  };
  const refreshing =
    data.resources.isFetching || data.subscriptions.isFetching || data.mcp.isFetching;
  return { refresh, refreshing };
}

function useResourcesPageState() {
  const navigate = useNavigate();
  const params = useResourcePageParams();
  const data = useResourcePageData(params);
  const actions = useResourceActions();
  const [newOpen, setNewOpen] = useState(false);
  const [newKind, setNewKind] = useState<ResourceSummary['kind']>('rules');
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [availability, setAvailability] = useState<ResourceSummary | null>(null);
  const [range, setRange] = useState<AvailabilityRange>('24h');
  const openAvailability = (resource: ResourceSummary) => {
    setRange('24h');
    setAvailability(resource);
  };
  const handlers = buildHandlers(actions, openAvailability);
  const { refresh, refreshing } = useRefreshAll(data);
  const listBack = useListBackState();
  const openCreate = (kind: ResourceCreateKey = 'rules') => {
    if (kind === 'mcp') {
      navigate('/mcp?new=1');
      return;
    }
    if (kind === 'subscriptions') {
      navigate('/subscriptions/new', { state: listBack });
      return;
    }
    if (kind === 'ai_model') {
      setAiOpen(true);
      return;
    }
    setNewKind(kind);
    setNewOpen(true);
  };
  return {
    navigate,
    params,
    data,
    actions,
    newOpen,
    setNewOpen,
    newKind,
    typePickerOpen,
    setTypePickerOpen,
    aiOpen,
    setAiOpen,
    availability,
    setAvailability,
    range,
    setRange,
    handlers,
    refresh,
    refreshing,
    openCreate,
  };
}

type ResourcesPageState = ReturnType<typeof useResourcesPageState>;

function AiModelsPageBody({
  params,
  data,
  handlers,
  onClearFilters,
}: {
  params: ResourcePageParams;
  data: ResourcePageData;
  handlers: ResourceCardHandlers;
  onClearFilters: () => void;
}) {
  return (
    <Suspense fallback={<LoadingState variant="card" label="正在加载 AI 模型" />}>
      <AiModelsView
        resources={data.items}
        counts={data.counts}
        stats={data.resourceStats}
        pagination={data.pagination}
        loading={data.resources.isPending || data.recoveringPage}
        error={data.resources.isError && !data.resources.data ? data.resources.error : null}
        onRetry={() => void data.resources.refetch()}
        handlers={handlers}
        typeFilter={params.aiType}
        enabledFilter={params.aiEnabled}
        query={params.query}
        onTypeFilterChange={params.setAiType}
        onEnabledFilterChange={params.setAiEnabled}
        onQueryChange={params.setQuery}
        onClearFilters={onClearFilters}
        view={params.view}
        onViewChange={params.setView}
        onRefresh={() => void data.resources.refetch()}
        refreshing={data.resources.isFetching}
        onPageChange={params.setPage}
      />
    </Suspense>
  );
}

function ResourcesPageMain({
  state,
  clearAiFilters,
}: {
  state: ResourcesPageState;
  clearAiFilters: () => void;
}) {
  const { params, data, handlers } = state;
  if (params.filter === 'ai_model') {
    return (
      <AiModelsPageBody
        params={params}
        data={data}
        handlers={handlers}
        onClearFilters={clearAiFilters}
      />
    );
  }
  if (params.filter === 'subscriptions') return <SubscriptionsBody data={data} params={params} />;
  if (params.filter === 'all') {
    return (
      <ResourceListBody
        params={params}
        data={data}
        handlers={handlers}
        onPickType={() => state.setTypePickerOpen(true)}
        onCreate={state.openCreate}
        onClear={() => clearResourceFilters(state.navigate)}
        onRefresh={state.refresh}
        refreshing={state.refreshing}
      />
    );
  }
  return (
    <ResourceListBody
      params={params}
      data={data}
      handlers={handlers}
      createKind={createKindOf(params.filter)}
      onCreate={state.openCreate}
      onClear={() => clearResourceFilters(state.navigate)}
      onRefresh={state.refresh}
      refreshing={state.refreshing}
    />
  );
}

export function ResourcesPageContent() {
  const state = useResourcesPageState();
  const clearAiFilters = useClearAiClusterFilters();
  const { params, data } = state;
  if (params.filter === 'mcp') {
    return (
      <div className="flex flex-col" data-testid="page-resources">
        <Suspense fallback={<LoadingState variant="card" label="正在加载 MCP 资源" />}>
          <McpResourcesView params={params} data={data} />
        </Suspense>
      </div>
    );
  }
  return (
    <div className="flex flex-col" data-testid="page-resources">
      <ResourcesPageMain state={state} clearAiFilters={clearAiFilters} />
      <ResourceTypePicker
        open={state.typePickerOpen}
        onOpenChange={state.setTypePickerOpen}
        onSelect={(key) => {
          state.setTypePickerOpen(false);
          state.openCreate(key);
        }}
      />
      <ResourcesPageDialogs
        newOpen={state.newOpen}
        onNewOpenChange={state.setNewOpen}
        newKind={state.newKind}
        initialRuleType={ruleTypeOfFilter(params.filter)}
        aiOpen={state.aiOpen}
        onAiOpenChange={state.setAiOpen}
        availability={state.availability}
        onAvailabilityChange={(open) => !open && state.setAvailability(null)}
        range={state.range}
        onRangeChange={state.setRange}
        pending={state.actions.pending}
        actionBusy={state.actions.busy}
        actionError={state.actions.error}
        onActionOpenChange={state.actions.close}
        onActionConfirm={() => void state.actions.confirm()}
      />
    </div>
  );
}
