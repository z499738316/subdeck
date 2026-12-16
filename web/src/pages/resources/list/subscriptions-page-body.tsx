import { useEffect, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Network, RadioTower, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { RefreshFailedBanner } from '@/components/common/refresh-failed-banner';
import { StatStrip, type StatItem } from '@/components/common/page-toolbar';
import { ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import { SearchInput } from '@/components/common/search-input';
import { formatNumber } from '@/lib/format';
import type { ResourcePageParams } from './use-resources-page';
import type { useResourcePageData } from './use-resource-page-data';
import { useListBackState } from '@/app/use-list-back-state';
import { ResourceCreateAction } from './resource-create-action';
import { ResourceListShell } from './resource-list-shell';
import { SubscriptionCardGrid, SubscriptionEngineBanner } from './subscription-cards';

type ResourcePageData = ReturnType<typeof useResourcePageData>;
type SubscriptionPagination = NonNullable<ResourcePageData['pagination']>;

function recoveringPageOf(pagination: SubscriptionPagination | null, page: number): boolean {
  if (!pagination) return false;
  if (pagination.total > 0) return page > pagination.totalPages;
  return page > 1;
}

function useSubscriptionsPageRecovery(
  pagination: SubscriptionPagination | null,
  page: number,
  replacePage: (page: number) => void,
): void {
  useEffect(() => {
    if (!pagination) return;
    if (pagination.total > 0 && page > pagination.totalPages) replacePage(pagination.totalPages);
    else if (pagination.total === 0 && page > 1) replacePage(1);
  }, [pagination, page, replacePage]);
}

function subscriptionStats(view: ResourcePageData['subscriptionView']): StatItem[] {
  if (!view) {
    const hint = '订阅不可用';
    return [
      { key: 'subscriptions-total', label: '订阅', icon: RadioTower, value: '—', hint },
      { key: 'subscriptions-enabled', label: '启用', icon: CheckCircle2, value: '—', hint },
      { key: 'subscriptions-nodes', label: '节点', icon: Network, value: '—', hint: '数据不足' },
      { key: 'subscriptions-attention', label: '异常', icon: AlertTriangle, value: '—', hint },
    ];
  }
  const enabled = view.summary.enabled;
  return [
    { key: 'subscriptions-total', label: '订阅', icon: RadioTower, value: view.summary.total },
    {
      key: 'subscriptions-enabled',
      label: '启用',
      icon: CheckCircle2,
      tone: 'success',
      value: enabled ?? '—',
      hint: enabled === null ? '统计不可用' : undefined,
    },
    { key: 'subscriptions-nodes', label: '节点', icon: Network, value: '—', hint: '数据不足' },
    {
      key: 'subscriptions-attention',
      label: '异常',
      icon: AlertTriangle,
      tone: view.summary.attention ? 'warn' : 'default',
      value: view.summary.attention,
    },
  ];
}

/** 无订阅时的页面内空态：只留说明与聚合入口；创建入口统一在搜索行右侧。 */
function subscriptionsEmptyState() {
  return (
    <div data-testid="state-empty">
      <EmptyState
        testId="empty-state-panel"
        title="暂无代理订阅。"
        description="点击右上角 + 新建代理订阅；卡片上可启停、体检、编辑或删除。"
        primary={
          <Button asChild size="sm" variant="secondary">
            <Link to="/aggregates?kind=substore">前往聚合配置</Link>
          </Button>
        }
      />
    </div>
  );
}

/** 有订阅但搜索无命中：明确空态 + 清除搜索，不重复创建入口。 */
function subscriptionsNoMatchState({ onClear }: { onClear: () => void }) {
  return (
    <div data-testid="state-filtered-empty">
      <EmptyState
        compact
        title="没有匹配的代理订阅。"
        description="换个名称或 host 关键词。"
        primary={
          <Button
            size="sm"
            variant="secondary"
            onClick={onClear}
            data-testid="action-clear-subscription-search"
          >
            清除搜索
          </Button>
        }
      />
    </div>
  );
}

function SubscriptionsToolbar({
  params,
  data,
  total,
  loading,
  onCreate,
}: {
  params: ResourcePageParams;
  data: ResourcePageData;
  total: number | null;
  loading: boolean;
  onCreate: () => void;
}) {
  const countText = loading ? '加载中…' : total === null ? '—' : `共 ${formatNumber(total)} 个订阅`;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <SearchInput
        id="subscription-search"
        value={params.query}
        onChange={params.setQuery}
        placeholder="搜索名称或 host"
        label="搜索代理订阅"
        className="max-w-[380px]"
      />
      <span
        className="text-meta text-muted"
        aria-live="polite"
        data-testid="subscriptions-result-count"
      >
        {countText}
      </span>
      <div className="ml-auto flex flex-wrap items-center gap-2 max-md:w-full max-md:justify-end">
        <Button
          variant="ghost"
          size="icon-lg"
          loading={data.subscriptions.isFetching}
          aria-label="刷新"
          title="刷新"
          onClick={() => void data.subscriptions.refetch()}
          data-testid="action-refresh-toolbar"
        >
          {data.subscriptions.isFetching ? null : <RefreshCw aria-hidden className="size-4" />}
        </Button>
        <ResourceCreateAction onClick={onCreate} label="新建代理订阅" />
      </div>
    </div>
  );
}

function subscriptionsErrorState(data: ResourcePageData) {
  return (
    <div data-testid="state-error">
      <ErrorState
        title="代理订阅加载失败"
        error={data.subscriptions.error}
        onRetry={() => void data.subscriptions.refetch()}
      />
    </div>
  );
}

function subscriptionsRefreshBanner(data: ResourcePageData) {
  if (!(Boolean(data.subscriptions.data) && data.subscriptions.isError)) return null;
  return (
    <RefreshFailedBanner
      message="代理订阅刷新失败，数据可能不是最新"
      onRetry={() => void data.subscriptions.refetch()}
      testId="subscriptions-refresh-error"
    />
  );
}

function subscriptionsCardsContent(
  items: NonNullable<ResourcePageData['subscriptionView']>['items'],
  pagination: SubscriptionPagination | null,
  onPageChange: (page: number) => void,
) {
  return (
    <>
      <SubscriptionCardGrid items={items} testId="subscriptions-cards-grid" />
      {pagination ? (
        <ListPagination
          total={pagination.total}
          page={pagination.page}
          pageSize={pagination.pageSize}
          pageCount={pagination.totalPages}
          unit="个"
          onPageChange={onPageChange}
        />
      ) : null}
    </>
  );
}

function withRefreshBanner(refreshBanner: ReactNode, content: ReactNode) {
  return (
    <>
      {refreshBanner}
      {content}
    </>
  );
}

/** 列表主体：加载/错误/命中/搜索空态/无订阅空态互斥，创建入口只在工具栏。 */
function SubscriptionsContent({
  data,
  view,
  items,
  searching,
  loading,
  pagination,
  onClearSearch,
  onPageChange,
}: {
  data: ResourcePageData;
  view: ResourcePageData['subscriptionView'];
  items: NonNullable<ResourcePageData['subscriptionView']>['items'];
  searching: boolean;
  loading: boolean;
  pagination: SubscriptionPagination | null;
  onClearSearch: () => void;
  onPageChange: (page: number) => void;
}) {
  if (loading) {
    return <ResourceCardSkeletons label="正在加载代理订阅" testId="state-loading" />;
  }
  if (data.subscriptions.error && !data.subscriptions.data) {
    return subscriptionsErrorState(data);
  }
  const refreshBanner = subscriptionsRefreshBanner(data);
  if (!view) return refreshBanner;
  if (items.length) {
    return withRefreshBanner(
      refreshBanner,
      subscriptionsCardsContent(items, pagination, onPageChange),
    );
  }
  if (searching) {
    return withRefreshBanner(refreshBanner, subscriptionsNoMatchState({ onClear: onClearSearch }));
  }
  return withRefreshBanner(refreshBanner, subscriptionsEmptyState());
}

/**
 * `/subscriptions`：统一列表壳 + 订阅卡。
 * 服务端分页/搜索（page/pageSize/q）；统计条总数/异常取 meta.summary，列表计数取 pagination.total。
 */
export function SubscriptionsBody({
  data,
  params,
}: {
  data: ResourcePageData;
  params: ResourcePageParams;
}) {
  const navigate = useNavigate();
  const listBack = useListBackState();
  const [searchParams] = useSearchParams();
  const requested = searchParams.get('new') === '1';
  useEffect(() => {
    if (!requested) return;
    navigate('/subscriptions/new', { replace: true, state: listBack });
  }, [requested, navigate, listBack]);
  const view = data.subscriptionView;
  const items = view?.items ?? [];
  const pagination = data.subscriptions.data?.pagination ?? null;
  const page = params.page;
  const recovering = recoveringPageOf(pagination, page);
  const loading = data.subscriptions.isPending || recovering;
  useSubscriptionsPageRecovery(pagination, page, params.replacePage);
  return (
    <ResourceListShell
      testId="subscriptions-view"
      title="代理订阅"
      stats={<StatStrip items={subscriptionStats(view)} />}
      nav={<ResourceTypeNav active="subscriptions" counts={data.counts} />}
      toolbarFill
      toolbar={
        <SubscriptionsToolbar
          params={params}
          data={data}
          total={pagination?.total ?? null}
          loading={loading}
          onCreate={() => navigate('/subscriptions/new', { state: listBack })}
        />
      }
    >
      <SubscriptionEngineBanner view={view} />
      <SubscriptionsContent
        data={data}
        view={view}
        items={items}
        searching={Boolean(params.query.trim())}
        loading={loading}
        pagination={pagination}
        onClearSearch={() => params.setQuery('')}
        onPageChange={params.setPage}
      />
    </ResourceListShell>
  );
}
