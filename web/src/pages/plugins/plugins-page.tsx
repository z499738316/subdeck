import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PackageCheck, Plus, Puzzle, ShieldCheck } from 'lucide-react';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { CardSkeleton } from '@/components/common/card-frame';
import { PluginCard, type PluginActionKind } from './plugin-card';
import { PluginStats, PluginsNoResults, PluginsToolbar } from './plugins-toolbar';
import { PluginsDialogLayer } from './plugins-dialog-layer';
import { filterPlugins, pluginCounts } from './plugin-ui-model';
import { usePluginActions, type DialogState } from './plugins-page-actions';

function isUnstable(items: PluginHostSummary[]): boolean {
  return items.some(
    (item) => Boolean(item.operation) || ['starting', 'stopping', 'updating'].includes(item.status),
  );
}

function usePluginsQuery() {
  return useQuery({
    queryKey: queryKeys.extensionsPlugins,
    queryFn: ({ signal }) => api.extensionsPlugins(signal),
    refetchInterval: (query) => (isUnstable(query.state.data?.data?.items ?? []) ? 1500 : false),
    refetchIntervalInBackground: false,
  });
}

function HeaderActions({
  canCheck,
  checking,
  onCheck,
  onAdd,
}: {
  canCheck: boolean;
  checking: boolean;
  onCheck: () => void;
  onAdd: () => void;
}) {
  return (
    <>
      <Button
        variant="secondary"
        size="lg"
        data-testid="plugins-check-updates"
        loading={checking}
        loadingLabel="检查中"
        disabled={!canCheck || checking}
        title={!canCheck ? '暂无插件' : undefined}
        className="max-md:flex-1"
        onClick={onCheck}
      >
        <PackageCheck aria-hidden className="size-4" />
        检查更新
      </Button>
      <Button
        variant="primary"
        size="lg"
        data-testid="plugins-add"
        className="max-md:flex-1"
        onClick={onAdd}
      >
        <Plus aria-hidden className="size-4" />
        添加插件
      </Button>
    </>
  );
}

function GridSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="正在加载插件" className="space-y-6">
      <div className="grid grid-cols-1 gap-[var(--sd-card-gap)] md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((item) => (
          <CardSkeleton key={item} />
        ))}
      </div>
    </div>
  );
}

function PluginsLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="正在加载插件">
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6">
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="sd-stat-tile sd-skeleton h-[104px] rounded-md" />
        ))}
      </div>
      <GridSkeleton />
    </div>
  );
}

function PluginsEmpty({ onAdd }: { onAdd: () => void }) {
  return (
    <EmptyState
      testId="plugins-empty"
      icon={<Puzzle className="size-7" />}
      title="还没有插件"
      description="从 Git 仓库或上传插件包安装插件；插件在 Subdeck 容器内以独立 Node 子进程运行，不会创建新容器。"
      primary={
        <Button variant="primary" size="lg" onClick={onAdd}>
          <Plus aria-hidden className="size-4" />
          添加插件
        </Button>
      }
    />
  );
}

function GridCards({
  items,
  pending,
  onAction,
  onToggle,
}: {
  items: PluginHostSummary[];
  pending: Record<string, string>;
  onAction: (item: PluginHostSummary, action: PluginActionKind) => void;
  onToggle: (item: PluginHostSummary, next: boolean) => void;
}) {
  return (
    <div
      data-testid="plugins-grid"
      className="grid grid-cols-1 gap-[var(--sd-card-gap)] md:grid-cols-2 xl:grid-cols-3"
    >
      {items.map((item) => (
        <PluginCard
          key={item.id}
          item={item}
          pendingAction={pending[item.id]}
          onAction={onAction}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
}

function FooterNote() {
  return (
    <div className="mt-6 flex items-start gap-2 rounded-md border border-border-soft bg-surface px-3 py-3 text-meta text-muted">
      <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
      插件运行在 Subdeck 容器内（独立 Node
      子进程），不会创建新容器；插件页面嵌入当前内容框，配置密钥加密保存在主库。
    </div>
  );
}

function usePluginFilters(
  items: PluginHostSummary[],
  params: URLSearchParams,
  setParams: ReturnType<typeof useSearchParams>[1],
) {
  const status = params.get('status') || 'all';
  const q = params.get('q') || '';
  const counts = pluginCounts(items);
  const visible = useMemo(() => filterPlugins(items, status, q), [items, status, q]);
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (!value || (key === 'status' && value === 'all')) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: false });
  };
  const clearFilters = () => setParams(new URLSearchParams(), { replace: false });
  return { status, q, counts, visible, setParam, clearFilters };
}

function RefreshErrorBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="mb-4 rounded-sm border border-warn bg-warn-soft p-2 text-meta text-warn">
      插件列表刷新失败，显示上次数据
      <Button variant="link" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

function PluginsListArea({
  filters,
  query,
  actions,
}: {
  filters: ReturnType<typeof usePluginFilters>;
  query: ReturnType<typeof usePluginsQuery>;
  actions: ReturnType<typeof usePluginActions>;
}) {
  return (
    <>
      <PluginsToolbar
        status={filters.status}
        q={filters.q}
        counts={filters.counts}
        shown={filters.visible.length}
        refreshing={query.isFetching}
        onStatus={(next) => filters.setParam('status', next)}
        onQuery={(next) => filters.setParam('q', next)}
        onRefresh={() => void query.refetch()}
      />
      {query.isError ? <RefreshErrorBanner onRetry={() => void query.refetch()} /> : null}
      {filters.visible.length === 0 ? (
        <PluginsNoResults onClear={filters.clearFilters} />
      ) : (
        <GridCards
          items={filters.visible}
          pending={actions.pending}
          onAction={(item, action) => void actions.run(item, action)}
          onToggle={actions.toggle}
        />
      )}
      <FooterNote />
    </>
  );
}

function PluginsLoaded({
  items,
  query,
  actions,
  filters,
  onAdd,
}: {
  items: PluginHostSummary[];
  query: ReturnType<typeof usePluginsQuery>;
  actions: ReturnType<typeof usePluginActions>;
  filters: ReturnType<typeof usePluginFilters>;
  onAdd: () => void;
}) {
  const stats = query.data?.data.stats;
  return (
    <>
      <PluginStats stats={stats} loading={false} />
      {items.length === 0 ? (
        <PluginsEmpty onAdd={onAdd} />
      ) : (
        <PluginsListArea filters={filters} query={query} actions={actions} />
      )}
    </>
  );
}

export default function PluginsPage() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<DialogState>(null);
  const query = usePluginsQuery();
  const actions = usePluginActions(queryClient, setDialog);
  const items = query.data?.data.items ?? [];
  const filters = usePluginFilters(items, params, setParams);
  const openAdd = () => setDialog({ kind: 'add' });
  return (
    <div data-testid="page-plugins">
      <PageHeader
        title="插件管理"
        description="从 Git 仓库或上传包安装插件，管理配置、版本与运行状态。"
        actions={
          <HeaderActions
            canCheck={items.length > 0}
            checking={actions.check.isPending}
            onCheck={() => actions.check.mutate()}
            onAdd={openAdd}
          />
        }
      />
      {query.isPending ? (
        <PluginsLoading />
      ) : query.isError && !query.data ? (
        <div data-testid="plugins-error">
          <ErrorState
            title="插件列表读取失败"
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        </div>
      ) : (
        <PluginsLoaded
          items={items}
          query={query}
          actions={actions}
          filters={filters}
          onAdd={openAdd}
        />
      )}
      <PluginsDialogLayer
        dialog={dialog}
        setDialog={setDialog}
        items={items}
        onAction={actions.run}
      />
    </div>
  );
}
