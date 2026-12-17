import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Radar, RefreshCw } from 'lucide-react';
import type { JsonObject, RuleFormat } from '@/pages/aggregates/aggregate-types';
import { asRecord } from './aggregate-model';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { TruncationNote } from '@/components/common/truncation-note';
import { ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SearchInput } from '@/components/common/search-input';
import {
  asSubscriptionSummary,
  summaryTitle,
  subscriptionEngineError,
  type SubscriptionSummary,
} from './subscription-model';
import { SubscriptionList } from './subscription-list';
import { SubscriptionEditorSheet } from './subscription-editor-sheet';
import { SubscriptionLinkDialog } from './subscription-link-dialog';
import { SubscriptionChecksDialog } from './subscription-checks-dialog';
import { InlineNote } from './ui-bits';
import {
  invalidateSubscriptionQueries,
  runSubscriptionDelete,
  runSubscriptionToggle,
  subscriptionDeleteFailureText,
  subscriptionToggleFailureText,
} from './subscription-actions';

interface SubscriptionsEmptyProps {
  searching: boolean;
  onCreate: () => void;
  onClearSearch: () => void;
}

interface SubscriptionsBodyProps {
  loading: boolean;
  error: unknown;
  engineError: string;
  items: SubscriptionSummary[];
  checks: JsonObject[];
  query: string;
  busyName: string;
  onRetry: () => void;
  onCreate: () => void;
  onEdit: (subscription: SubscriptionSummary) => void;
  onLink: (subscription: SubscriptionSummary) => void;
  onCheck: (subscription: SubscriptionSummary) => void;
  onDelete: (subscription: SubscriptionSummary) => void;
  onToggle: (subscription: SubscriptionSummary, enabled: boolean) => void;
  onClearSearch: () => void;
}

function SubscriptionsEmpty(props: SubscriptionsEmptyProps) {
  if (props.searching) {
    return (
      <EmptyState
        compact
        testId="subscriptions-filtered-empty"
        title="没有匹配的代理订阅。"
        description="换个关键词或清空搜索。"
        primary={
          <Button variant="secondary" onClick={props.onClearSearch}>
            清除搜索
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      icon={<Radar aria-hidden className="size-6" />}
      title="还没有代理订阅"
      description="先创建一个远程订阅或本地订阅，再把它加入聚合或整包配置。"
      primary={
        <Button variant="primary" onClick={props.onCreate}>
          <Plus aria-hidden className="size-4" />
          新建订阅
        </Button>
      }
    />
  );
}

function SubscriptionsBody(props: SubscriptionsBodyProps) {
  if (props.loading) return <ResourceCardSkeletons label="正在加载代理订阅" />;
  if (props.error) return <ErrorState error={props.error} onRetry={props.onRetry} />;
  if (props.engineError)
    return <ErrorState message={props.engineError} noRetry onRetry={props.onRetry} />;
  if (props.items.length === 0) {
    return (
      <SubscriptionsEmpty
        searching={Boolean(props.query.trim())}
        onCreate={props.onCreate}
        onClearSearch={props.onClearSearch}
      />
    );
  }
  return (
    <SubscriptionList
      items={props.items}
      checks={props.checks}
      busyName={props.busyName}
      onEdit={props.onEdit}
      onLink={props.onLink}
      onCheck={props.onCheck}
      onDelete={props.onDelete}
      onToggle={props.onToggle}
    />
  );
}

function useSubscriptionsData(open: boolean, page: number, query: string) {
  const trimmed = query.trim();
  const params = React.useMemo(
    () => ({
      page,
      pageSize: 50,
      ...(trimmed ? { q: trimmed } : {}),
    }),
    [page, trimmed],
  );
  const checksParams = React.useMemo(() => ({ page: 1, pageSize: 200 }), []);
  const overview = useQuery({
    queryKey: queryKeys.subscriptionsOverview,
    queryFn: () => api.substoreOverview(),
    enabled: open,
  });
  const subscriptions = useQuery({
    queryKey: [...queryKeys.subscriptions, 'list', params],
    queryFn: () => api.subscriptions(params),
    enabled: open,
  });
  const checks = useQuery({
    queryKey: queryKeys.subscriptionChecksList(checksParams),
    queryFn: () => api.subscriptionChecks(checksParams),
    enabled: open,
  });
  const items = React.useMemo(
    () => (subscriptions.data?.data || []).map((item) => asSubscriptionSummary(item)),
    [subscriptions.data],
  );
  return { overview, subscriptions, checks, items };
}

async function invalidateSubscriptions(queryClient: ReturnType<typeof useQueryClient>) {
  await invalidateSubscriptionQueries(queryClient);
}

function useSubscriptionActions(
  invalidate: () => Promise<void>,
  deleteTarget: SubscriptionSummary | null,
  setDeleteTarget: (value: SubscriptionSummary | null) => void,
) {
  const queryClient = useQueryClient();
  const [busyName, setBusyName] = React.useState('');
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (deleteTarget) setDeleteError(null);
  }, [deleteTarget]);
  const toggle = async (subscription: SubscriptionSummary, enabled: boolean) => {
    setBusyName(subscription.id);
    try {
      await runSubscriptionToggle(queryClient, subscription.id, enabled);
    } catch (err) {
      toast.error('切换失败', subscriptionToggleFailureText(err));
    } finally {
      setBusyName('');
    }
  };
  const runCheck = async (subscription: SubscriptionSummary) => {
    setBusyName(subscription.id);
    try {
      const created = await api.createCheckRun({
        type: 'subscription',
        scope: { mode: 'selected', subscriptionIds: [subscription.id] },
      });
      let run = created.data;
      while (run.status === 'queued' || run.status === 'running') {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        run = (await api.checkRun(run.id)).data;
      }
      await invalidate();
      if (run.status === 'finished')
        toast.success('体检完成', `${summaryTitle(subscription)}：正常`);
      else toast.error('体检失败', `${summaryTitle(subscription)}：${run.status}`);
    } catch (err) {
      toast.error('体检失败', errorMessage(err));
    } finally {
      setBusyName('');
    }
  };
  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await runSubscriptionDelete(queryClient, deleteTarget.id);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(subscriptionDeleteFailureText(err));
    } finally {
      setDeleting(false);
    }
  };
  return { busyName, deleting, deleteError, setDeleteError, toggle, runCheck, remove };
}

function SubscriptionsToolbar({
  count,
  refreshing,
  showCreate,
  onCreate,
  onChecks,
  onRefresh,
}: {
  count: number;
  refreshing: boolean;
  showCreate: boolean;
  onCreate: () => void;
  onChecks: () => void;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {showCreate ? (
        <Button variant="primary" size="sm" onClick={onCreate}>
          <Plus aria-hidden className="size-3.5" />
          新建订阅
        </Button>
      ) : null}
      <Button variant="secondary" size="sm" onClick={onChecks}>
        <Radar aria-hidden className="size-3.5" />
        体检概览
      </Button>
      <Button variant="ghost" size="sm" loading={refreshing} onClick={onRefresh}>
        <RefreshCw aria-hidden className="size-3.5" />
        刷新
      </Button>
      <InlineNote>共 {count} 个订阅；密钥保存后不再显示。</InlineNote>
    </div>
  );
}

function useSubscriptionsManager(open: boolean, page: number, query: string) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = React.useState<SubscriptionSummary | null>(null);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [linkTarget, setLinkTarget] = React.useState<SubscriptionSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<SubscriptionSummary | null>(null);
  const [checksOpen, setChecksOpen] = React.useState(false);
  const data = useSubscriptionsData(open, page, query);
  const invalidate = () => invalidateSubscriptions(queryClient);
  const actions = useSubscriptionActions(invalidate, deleteTarget, setDeleteTarget);
  const openEditor = (subscription: SubscriptionSummary | null) => {
    setEditing(subscription);
    setEditorOpen(true);
  };
  return {
    data,
    invalidate,
    actions,
    editing,
    editorOpen,
    setEditorOpen,
    linkTarget,
    setLinkTarget,
    deleteTarget,
    setDeleteTarget,
    checksOpen,
    setChecksOpen,
    openEditor,
  };
}

function SubscriptionRelatedDialogs({
  manager,
  formats,
}: {
  manager: ReturnType<typeof useSubscriptionsManager>;
  formats: RuleFormat[];
}) {
  return (
    <>
      <SubscriptionEditorSheet
        open={manager.editorOpen}
        onOpenChange={manager.setEditorOpen}
        subscription={manager.editing}
        onSaved={() => void manager.invalidate()}
      />
      <SubscriptionLinkDialog
        open={Boolean(manager.linkTarget)}
        onOpenChange={(next) => (next ? undefined : manager.setLinkTarget(null))}
        subscription={manager.linkTarget}
        formats={formats}
      />
      <SubscriptionChecksDialog open={manager.checksOpen} onOpenChange={manager.setChecksOpen} />
      <ConfirmDialog
        open={Boolean(manager.deleteTarget)}
        onOpenChange={(next) => (next ? undefined : manager.setDeleteTarget(null))}
        title={`删除订阅「${manager.deleteTarget ? summaryTitle(manager.deleteTarget) : ''}」？`}
        description="本地配置、隐藏公开链接与体检历史会删除，并从聚合与整包配置移除；引擎恢复后再清理引擎副本。"
        tone="danger"
        confirmLabel="删除订阅"
        requireCheckbox="我了解本地配置、隐藏链接与体检历史会删除"
        loading={manager.actions.deleting}
        error={manager.actions.deleteError}
        onConfirm={() => void manager.actions.remove()}
      />
    </>
  );
}

interface SubscriptionsDialogBodyProps {
  manager: ReturnType<typeof useSubscriptionsManager>;
  query: string;
  page: number;
  onQueryChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onClearSearch: () => void;
}

function subscriptionsDialogState(
  manager: ReturnType<typeof useSubscriptionsManager>,
  page: number,
  query: string,
) {
  const pagination = manager.data.subscriptions.data?.pagination;
  const outOfRange = Boolean(pagination && pagination.total > 0 && page > pagination.totalPages);
  const loading =
    manager.data.subscriptions.isPending || manager.data.overview.isPending || outOfRange;
  const error = manager.data.subscriptions.error || manager.data.overview.error;
  const engineError = subscriptionEngineError(manager.data.overview.data);
  const checksTotal = manager.data.checks.data?.pagination.total ?? 0;
  const checksShown = manager.data.checks.data?.data?.length ?? 0;
  const checksTruncated = checksTotal > checksShown;
  const showPagination = Boolean(
    pagination &&
    pagination.total > 0 &&
    manager.data.items.length > 0 &&
    !loading &&
    !error &&
    !engineError,
  );
  const trueEmpty =
    manager.data.items.length === 0 && !query.trim() && !loading && !error && !engineError;
  return {
    pagination,
    loading,
    error,
    engineError,
    checksTotal,
    checksShown,
    checksTruncated,
    showPagination,
    showCreate: !trueEmpty,
  };
}

type PaginationState = NonNullable<ReturnType<typeof subscriptionsDialogState>['pagination']>;

function SubscriptionsDialogPagination({
  pagination,
  onPageChange,
}: {
  pagination: PaginationState;
  onPageChange: (page: number) => void;
}) {
  return (
    <ListPagination
      total={pagination.total}
      page={pagination.page}
      pageSize={pagination.pageSize}
      pageCount={pagination.totalPages}
      unit="个"
      testId="subscriptions-pagination"
      onPageChange={onPageChange}
    />
  );
}

function SubscriptionsDialogBody(props: SubscriptionsDialogBodyProps) {
  const { manager, query, page, onQueryChange, onPageChange, onClearSearch } = props;
  const state = subscriptionsDialogState(manager, page, query);
  const data = manager.data;
  const actions = manager.actions;
  return (
    <DialogBody className="flex flex-col gap-3">
      <SubscriptionsToolbar
        count={state.pagination?.total ?? data.items.length}
        refreshing={data.subscriptions.isFetching}
        showCreate={state.showCreate}
        onCreate={() => manager.openEditor(null)}
        onChecks={() => manager.setChecksOpen(true)}
        onRefresh={() => void data.subscriptions.refetch()}
      />
      <SearchInput
        id="subscription-search"
        value={query}
        onChange={onQueryChange}
        onClear={onClearSearch}
        debounceMs={200}
        placeholder="搜索订阅名称"
        label="搜索订阅"
        className="max-w-[320px]"
      />
      {state.checksTruncated ? (
        <TruncationNote testId="subscription-checks-truncated">
          体检结果仅显示前 {state.checksShown} 个（共 {state.checksTotal} 个），可搜索缩小范围
        </TruncationNote>
      ) : null}
      <SubscriptionsBody
        loading={state.loading}
        error={state.error}
        engineError={state.engineError}
        items={data.items}
        checks={(data.checks.data?.data || []).map(asRecord)}
        query={query}
        busyName={actions.busyName}
        onRetry={() => {
          void data.subscriptions.refetch();
          void data.overview.refetch();
        }}
        onCreate={() => manager.openEditor(null)}
        onEdit={manager.openEditor}
        onLink={manager.setLinkTarget}
        onCheck={(subscription) => void actions.runCheck(subscription)}
        onDelete={manager.setDeleteTarget}
        onToggle={(subscription, enabled) => void actions.toggle(subscription, enabled)}
        onClearSearch={onClearSearch}
      />
      {state.showPagination && state.pagination ? (
        <SubscriptionsDialogPagination pagination={state.pagination} onPageChange={onPageChange} />
      ) : null}
    </DialogBody>
  );
}

function useSubscriptionsDialogPaging(open: boolean) {
  const [page, setPage] = React.useState(1);
  const [query, setQuery] = React.useState('');
  React.useEffect(() => {
    setPage(1);
    setQuery('');
  }, [open]);
  return { page, setPage, query, setQuery };
}

function useSubscriptionsPageSync(
  open: boolean,
  pagination: { total: number; totalPages: number } | undefined,
  page: number,
  setPage: (page: number) => void,
) {
  React.useEffect(() => {
    if (!open || !pagination) return;
    if (pagination.total === 0) {
      if (page !== 1) setPage(1);
      return;
    }
    if (page > pagination.totalPages) setPage(pagination.totalPages);
  }, [open, pagination, page, setPage]);
}

export function SubscriptionsDialog({
  open,
  onOpenChange,
  formats,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  formats: RuleFormat[];
}) {
  const { page, setPage, query, setQuery } = useSubscriptionsDialogPaging(open);
  const manager = useSubscriptionsManager(open, page, query);
  const pagination = manager.data.subscriptions.data?.pagination;
  useSubscriptionsPageSync(open, pagination, page, setPage);
  const onQueryChange = (value: string) => {
    setQuery(value);
    setPage(1);
  };
  const onClearSearch = () => {
    setQuery('');
    setPage(1);
  };
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          size="xl"
          className="max-w-[840px]"
          data-testid="dialog-subscriptions"
          aria-describedby={undefined}
        >
          <DialogHeader>
            <DialogTitle>代理订阅</DialogTitle>
            <DialogDescription>
              Sub-Store 订阅读写、访问密钥与体检；编辑后聚合和整包配置自动使用新值。
            </DialogDescription>
          </DialogHeader>
          <SubscriptionsDialogBody
            manager={manager}
            query={query}
            page={page}
            onQueryChange={onQueryChange}
            onPageChange={setPage}
            onClearSearch={onClearSearch}
          />
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SubscriptionRelatedDialogs manager={manager} formats={formats} />
    </>
  );
}
