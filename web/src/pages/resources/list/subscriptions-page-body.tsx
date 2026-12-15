import { useEffect, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Network, RadioTower, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { RefreshFailedBanner } from '@/components/common/refresh-failed-banner';
import { StatStrip, type StatItem } from '@/components/common/page-toolbar';
import { ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import { SearchInput } from '@/components/common/search-input';
import type { ResourcePageParams } from './use-resources-page';
import type { useResourcePageData } from './use-resource-page-data';
import { useListBackState } from '@/app/use-list-back-state';
import { ResourceCreateAction } from './resource-create-action';
import { ResourceListShell } from './resource-list-shell';
import { SubscriptionCardGrid, SubscriptionEngineBanner } from './subscription-cards';
import { subscriptionMatchesQuery } from './subscription-check-model';

type ResourcePageData = ReturnType<typeof useResourcePageData>;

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
  const enabled = view.items.filter((item) => item.enabled).length;
  return [
    { key: 'subscriptions-total', label: '订阅', icon: RadioTower, value: view.summary.total },
    {
      key: 'subscriptions-enabled',
      label: '启用',
      icon: CheckCircle2,
      tone: 'success',
      value: enabled,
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
  count,
  onCreate,
}: {
  params: ResourcePageParams;
  data: ResourcePageData;
  count: number;
  onCreate: () => void;
}) {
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
      <span className="text-meta text-muted" aria-live="polite">
        {data.subscriptions.isPending ? '加载中…' : `${count} 个订阅`}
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

/** 列表主体：加载/错误/命中/搜索空态/无订阅空态互斥，创建入口只在工具栏。 */
function SubscriptionsContent({
  data,
  view,
  items,
  searching,
  onClearSearch,
}: {
  data: ResourcePageData;
  view: ResourcePageData['subscriptionView'];
  items: NonNullable<ResourcePageData['subscriptionView']>['items'];
  searching: boolean;
  onClearSearch: () => void;
}) {
  if (data.subscriptions.isPending) {
    return <ResourceCardSkeletons label="正在加载代理订阅" testId="state-loading" />;
  }
  if (data.subscriptions.error && !data.subscriptions.data) {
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
  const refreshBanner =
    Boolean(data.subscriptions.data) && data.subscriptions.isError ? (
      <RefreshFailedBanner
        message="代理订阅刷新失败，数据可能不是最新"
        onRetry={() => void data.subscriptions.refetch()}
        testId="subscriptions-refresh-error"
      />
    ) : null;
  const withBanner = (content: ReactNode) => (
    <>
      {refreshBanner}
      {content}
    </>
  );
  if (!view) return refreshBanner;
  if (items.length) {
    return withBanner(<SubscriptionCardGrid items={items} testId="subscriptions-cards-grid" />);
  }
  if (view.items.length && searching) {
    return withBanner(subscriptionsNoMatchState({ onClear: onClearSearch }));
  }
  if (!view.items.length) return withBanner(subscriptionsEmptyState());
  return refreshBanner;
}

/**
 * `/subscriptions`：统一列表壳 + 订阅卡。
 * 卡片与顶部统计同用 subscriptionChecks Query；页面数据未就绪时只显示骨架/错误，避免重复状态。
 * 搜索按名称/内部标识/host 客户端过滤（与「全部」列表同一匹配函数），内部标识不展示。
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
  const items = view
    ? view.items.filter((item) => subscriptionMatchesQuery(item, params.query))
    : [];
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
          count={items.length}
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
        onClearSearch={() => params.setQuery('')}
      />
    </ResourceListShell>
  );
}
