import { lazy, Suspense, useState, type ComponentProps } from 'react';
import { LoadingState } from '@/components/common/loading-state';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useListBackState } from '@/app/use-list-back-state';
import { Button } from '@/components/ui/button';
import { cardEntryStyle } from '@/components/common/card-entry';
import { StatStrip } from '@/components/common/page-toolbar';
import { errorMessage } from '@/lib/errors';
import type { ResourceSummary } from '@/lib/contracts/generated';

const McpResourcesDialogs = lazy(async () => ({
  default: (await import('@/pages/mcp/servers/mcp-resources-dialogs')).McpResourcesDialogs,
}));

const McpResourcesView = lazy(async () => ({
  default: (await import('@/pages/mcp/servers/mcp-resources-view')).McpResourcesView,
}));

const AiModelsView = lazy(async () => ({
  default: (await import('@/pages/resources/ai-models/ai-models-view')).AiModelsView,
}));
import { filterServers } from '@/pages/mcp/servers/server-model';
import { BuiltinServerCard, McpServerCard } from '@/pages/mcp/servers/server-cards';
import {
  pendingFor,
  useMcpResourcesController,
} from '@/pages/mcp/servers/use-mcp-resources-controller';
import type { AvailabilityRange } from './constants';
import { ResourceTypePicker } from './resource-type-picker';
import type { ResourceCreateKey } from './resource-type-picker-items';
import { CREATE_LABELS, LIST_TITLES, createKindOf, ruleTypeOfFilter } from './resource-list-copy';
import { ResourceListShell } from './resource-list-shell';
import { resourceListStats } from './resource-list-stats';
import type { ResourceListMcpSection } from './resource-list-types';
import { ResourcesFilterBar } from './resources-filter-bar';
import { ResourcesPageDialogs } from './resources-page-dialogs';
import { ResourcesPageList } from './resources-page-list';
import { ResourcesToolbarRow } from './resources-page-toolbar-row';
import type { ResourceCardHandlers } from './resource-card';
import {
  SubscriptionCard,
  SubscriptionCardsInlineStatus,
  SubscriptionEngineBanner,
  type ResourceListSubscriptionSection,
} from './subscription-cards';
import { subscriptionMatchesQuery } from './subscription-check-model';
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
  mcp?: ResourceListMcpSection;
  subscriptions?: ResourceListSubscriptionSection;
}

function resourceListFilters(params: ResourcePageParams, data: ResourcePageData) {
  return (
    <ResourcesFilterBar
      filter={params.filter}
      aiType={params.aiType}
      counts={data.counts}
      aiCounts={data.aiCounts}
      onAiTypeChange={params.setAiType}
    />
  );
}

interface ResourceToolbarOptions {
  resultCount: number;
  onRefresh: () => void;
  refreshing: boolean;
  onCreate: () => void;
  createLabel: string;
}

function resourceListToolbar(
  params: ResourcePageParams,
  data: ResourcePageData,
  options: ResourceToolbarOptions,
) {
  return (
    <ResourcesToolbarRow
      filter={params.filter}
      query={params.query}
      onQueryChange={params.setQuery}
      view={params.view}
      onViewChange={params.setView}
      resultCount={options.resultCount}
      truncatedTotal={
        data.resourceTotal !== null && data.resourceTotal > data.items.length
          ? data.resourceTotal
          : null
      }
      loading={data.resources.isPending}
      onRefresh={options.onRefresh}
      refreshing={options.refreshing}
      onCreate={options.onCreate}
      createLabel={options.createLabel}
    />
  );
}

/** 列表主体：资源卡 + 订阅卡 + MCP 卡共用同一栅格；结果数同步包含两类附加卡。 */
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
  mcp,
  subscriptions,
}: ResourceListBodyProps) {
  const resultCount = data.filtered.length + (subscriptions?.count ?? 0) + (mcp?.count ?? 0);
  const openCreate = onPickType ?? (() => onCreate(createKind));
  const createLabel = CREATE_LABELS[params.filter];
  return (
    <ResourceListShell
      testId="resources-view"
      title={LIST_TITLES[params.filter]}
      stats={<StatStrip items={resourceListStats(data.items, params.filter, data.sourceState)} />}
      nav={resourceListFilters(params, data)}
      toolbarFill
      toolbar={resourceListToolbar(params, data, {
        resultCount,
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
        items={data.filtered}
        loading={data.resources.isPending}
        error={data.resources.isError && !data.resources.data ? data.resources.error : null}
        refreshFailed={Boolean(data.resources.data) && data.resources.isError}
        view={params.view}
        handlers={handlers}
        onRetry={() => void data.resources.refetch()}
        onClear={onClear}
        mcp={mcp}
        subscriptions={subscriptions}
      />
      {subscriptions?.status}
      {mcp?.status}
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

function clearResourceFilters(
  params: ResourcePageParams,
  navigate: ReturnType<typeof useNavigate>,
): void {
  params.setQuery('');
  params.setAiType('all');
  navigate('/');
}

/**
 * AI 集群筛选清除：一次删除 q/model/enabled，留在 /ai-models（不跳回全部资源）。
 * 三个 setter 分别基于同一份 searchParams，连续调用会互相覆盖，因此这里原子删除。
 */
function useClearAiClusterFilters(): () => void {
  const [searchParams, setSearchParams] = useSearchParams();
  return () => {
    const next = new URLSearchParams(searchParams);
    next.delete('q');
    next.delete('model');
    next.delete('enabled');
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

function McpInlineStatus({
  pending,
  error,
  onRetry,
}: {
  pending: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (pending) {
    return (
      <p role="status" className="text-meta text-muted">
        MCP 服务加载中…
      </p>
    );
  }
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-sm border border-danger/30 bg-danger-soft/40 px-3 py-2 text-meta text-danger"
    >
      <span>MCP 服务加载失败：{errorMessage(error)}</span>
      <Button size="sm" variant="ghost" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

function AllMcpCards({
  controller,
  servers,
  builtin,
  offset,
}: {
  controller: ReturnType<typeof useMcpResourcesController>;
  servers: Array<ComponentProps<typeof McpServerCard>['server']>;
  builtin: ComponentProps<typeof BuiltinServerCard>['server'] | undefined;
  offset: number;
}) {
  return (
    <>
      {builtin ? (
        <BuiltinServerCard
          server={builtin}
          actions={controller.actions}
          updating={pendingFor(controller.updateMutation, builtin)}
          style={cardEntryStyle(offset)}
        />
      ) : null}
      {servers.map((server, index) => (
        <McpServerCard
          key={server.id}
          server={server}
          actions={controller.actions}
          checking={pendingFor(controller.checkMutation, server)}
          updating={pendingFor(controller.updateMutation, server)}
          feedback={controller.feedback[server.id] ?? null}
          onDismissFeedback={() => controller.dismissFeedback(server.id)}
          style={cardEntryStyle(offset + (builtin ? 1 : 0) + index)}
        />
      ))}
    </>
  );
}

/**
 * 「全部」列表的订阅段：数据来自订阅体检 items，与资源/MCP 同搜索词、同栅格。
 * 计数芯片的「代理订阅」仍取 summary.total（未过滤），这里只统计实际渲染的卡。
 */
function buildAllSubscriptionSection(
  params: ResourcePageParams,
  data: ResourcePageData,
): ResourceListSubscriptionSection {
  const view = data.subscriptionView;
  const items = view
    ? view.items.filter((item) => subscriptionMatchesQuery(item, params.query))
    : [];
  const include = Boolean(view) && items.length > 0;
  return {
    cards: include
      ? items.map((item, index) => (
          <SubscriptionCard
            key={item.name}
            item={item}
            style={cardEntryStyle(data.filtered.length + index)}
          />
        ))
      : null,
    count: include ? items.length : 0,
    hasItems: include,
    banner: data.resources.isPending ? null : <SubscriptionEngineBanner view={view} />,
    status: data.resources.isPending ? null : (
      <SubscriptionCardsInlineStatus
        pending={data.subscriptions.isPending}
        error={data.subscriptions.isError ? data.subscriptions.error : null}
        onRetry={() => void data.subscriptions.refetch()}
      />
    ),
  };
}

/**
 * 「全部」列表的 MCP 段：内置 + 外部（同一搜索词过滤），与资源卡同栅格/同卡高；
 * 资源为空且没有外部命中时不渲染（保留原空态），但内置始终计入「全部」计数。
 */
function buildAllMcpSection(
  params: ResourcePageParams,
  data: ResourcePageData,
  controller: ReturnType<typeof useMcpResourcesController>,
  offset: number,
): ResourceListMcpSection {
  const ready = Boolean(data.mcp.data) && !data.mcp.isError;
  const servers = ready ? filterServers(data.mcpParts.external, params.query) : [];
  const builtin = ready && !params.query.trim() ? data.mcpParts.builtin : undefined;
  const hasExternal = servers.length > 0;
  const include = ready && (hasExternal || data.filtered.length > 0);
  return {
    cards: include ? (
      <AllMcpCards controller={controller} servers={servers} builtin={builtin} offset={offset} />
    ) : null,
    count: include ? servers.length + (builtin ? 1 : 0) : 0,
    hasExternal,
    status: data.resources.isPending ? null : (
      <McpInlineStatus
        pending={data.mcp.isPending}
        error={data.mcp.isError ? data.mcp.error : null}
        onRetry={() => void data.mcp.refetch()}
      />
    ),
  };
}

/** 「全部」：资源 + 订阅 + MCP 卡片共用同一栅格与同一份 Query/操作。 */
function AllResourcesBody({ state }: { state: ResourcesPageState }) {
  const { params, data, handlers } = state;
  const controller = useMcpResourcesController(params, data);
  const subscriptions = buildAllSubscriptionSection(params, data);
  const mcp = buildAllMcpSection(
    params,
    data,
    controller,
    data.filtered.length + subscriptions.count,
  );
  const mcpDialogsOpen = Boolean(
    controller.editorOpen || controller.dialogKind || controller.deleteTarget,
  );
  return (
    <>
      <ResourceListBody
        params={params}
        data={data}
        handlers={handlers}
        onPickType={() => state.setTypePickerOpen(true)}
        onCreate={state.openCreate}
        onClear={() => clearResourceFilters(params, state.navigate)}
        onRefresh={state.refresh}
        refreshing={state.refreshing}
        mcp={mcp}
        subscriptions={subscriptions}
      />
      {mcpDialogsOpen ? (
        <Suspense fallback={null}>
          <McpResourcesDialogs controller={controller} />
        </Suspense>
      ) : null}
    </>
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
      <Suspense fallback={<LoadingState variant="card" label="正在加载 AI 模型" />}>
        <AiModelsView
          resources={data.items}
          counts={data.counts}
          loading={data.resources.isPending}
          error={data.resources.isError && !data.resources.data ? data.resources.error : null}
          onRetry={() => void data.resources.refetch()}
          handlers={handlers}
          typeFilter={params.aiType}
          enabledFilter={params.aiEnabled}
          query={params.query}
          onTypeFilterChange={params.setAiType}
          onEnabledFilterChange={params.setAiEnabled}
          onQueryChange={params.setQuery}
          onClearFilters={clearAiFilters}
          view={params.view}
          onViewChange={params.setView}
          onRefresh={() => void data.resources.refetch()}
          refreshing={data.resources.isFetching}
        />
      </Suspense>
    );
  }
  if (params.filter === 'subscriptions') return <SubscriptionsBody data={data} params={params} />;
  if (params.filter === 'all') return <AllResourcesBody state={state} />;
  return (
    <ResourceListBody
      params={params}
      data={data}
      handlers={handlers}
      createKind={createKindOf(params.filter)}
      onCreate={state.openCreate}
      onClear={() => clearResourceFilters(params, state.navigate)}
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
