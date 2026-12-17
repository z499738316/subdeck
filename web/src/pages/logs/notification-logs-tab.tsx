import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { PageToolbar } from '@/components/common/page-toolbar';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { formatDateTime } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import { useNotificationDeliveries } from './logs-queries';
import { useLogsSearch, useTabRangeCleanup } from './logs-url';
import type { NotifyLog } from './log-model';
import { formatNotifyOutcomeMeta, notifyResultMeta } from './notify-log-display';

type NotifyColumn = ColumnDef<typeof dataTableFeatures, NotifyLog>;

function resultBadge(result: string, attempts: number, durationMs: number) {
  const meta = notifyResultMeta(result);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone={meta.tone}>{meta.label}</Badge>
      <span className="text-meta text-muted num">
        {formatNotifyOutcomeMeta(durationMs, attempts)}
      </span>
    </div>
  );
}

const notifyColumns: NotifyColumn[] = [
  {
    header: '时间',
    meta: { mobileLabel: '时间' },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta">{formatDateTime(row.original.createdAt)}</span>
    ),
  },
  {
    header: '事件',
    meta: { mobileLabel: '事件' },
    cell: ({ row }) => <span className="text-label text-text-soft">{row.original.eventLabel}</span>,
  },
  {
    header: '对象',
    meta: { mobileLabel: '对象' },
    cell: ({ row }) => (
      <span className="block max-w-[220px] truncate text-meta text-text-soft">
        {row.original.objectName || '—'}
      </span>
    ),
  },
  {
    header: '渠道',
    meta: { mobileLabel: '渠道' },
    cell: ({ row }) => (
      <span className="text-meta text-text-soft">{row.original.channelName || '—'}</span>
    ),
  },
  {
    header: '结果',
    meta: { mobileLabel: '结果' },
    cell: ({ row }) =>
      resultBadge(row.original.result, row.original.attempts, row.original.durationMs),
  },
  {
    header: '原因',
    meta: { mobileLabel: '原因' },
    cell: ({ row }) => (
      <span
        className="block max-w-[280px] truncate text-meta text-muted"
        title={row.original.reason || undefined}
      >
        {row.original.reason || '—'}
      </span>
    ),
  },
];

function NotifyEmpty() {
  return (
    <EmptyState
      compact
      title="还没有发送记录"
      description="通知渠道发送后会在这里留下记录。"
      primary={
        <Button variant="secondary" size="sm" asChild>
          <Link to="/settings?section=notify">前往设置添加渠道</Link>
        </Button>
      }
    />
  );
}

function notifyListFooter({
  visible,
  total,
  maxReached,
  canShowMore,
  onShowMore,
}: {
  visible: number;
  total: number;
  maxReached: boolean;
  canShowMore: boolean;
  onShowMore: () => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <span className="text-meta text-muted">
        显示 {visible} / {total} 条（最多 100 条）
      </span>
      {canShowMore ? (
        <Button variant="secondary" size="sm" onClick={onShowMore} data-testid="notify-show-more">
          显示更多
        </Button>
      ) : maxReached ? (
        <span className="text-meta text-dim">达到 100 条上限</span>
      ) : null}
    </div>
  );
}

function NotifyToolbar({
  count,
  fetching,
  onRefresh,
}: {
  count: number;
  fetching: boolean;
  onRefresh: () => void;
}) {
  return (
    <PageToolbar ariaLabel="通知记录筛选">
      <p className="min-w-0 flex-1 text-meta text-muted">
        最近 30 天的发送记录，只读；删除渠道不删除历史，不提供重试或测试。
      </p>
      <span className="text-meta text-muted">共 {count} 条</span>
      <Button
        variant="secondary"
        size="lg"
        loading={fetching}
        disabled={fetching}
        onClick={onRefresh}
      >
        刷新
      </Button>
    </PageToolbar>
  );
}

export function NotificationLogsTab({ refreshToken = 0 }: { refreshToken?: number }) {
  const queryClient = useQueryClient();
  const { params, patch } = useLogsSearch();
  const cleanup = useTabRangeCleanup('notify', params, patch);
  const query = useNotificationDeliveries(cleanup.owned);

  React.useEffect(() => {
    if (refreshToken === 0) return;
    void queryClient.resetQueries({ queryKey: queryKeys.notificationDeliveries() });
  }, [refreshToken, queryClient]);

  const rows = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const maxReached = rows.length >= 100 && rows.length < total;
  const canShowMore = Boolean(query.hasNextPage) && rows.length < 100;

  return (
    <div className="flex flex-col gap-6" data-testid="tab-notify">
      <NotifyToolbar
        count={total}
        fetching={query.isFetching}
        onRefresh={() => void query.refetch()}
      />
      {query.isError && !query.data ? (
        <ErrorState
          title="无法读取通知记录"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div className="rounded-lg border border-border-soft bg-surface p-3">
          <DataTable
            columns={notifyColumns}
            data={rows}
            isLoading={query.isLoading}
            getRowId={(row) => String(row.id)}
            empty={<NotifyEmpty />}
            ariaLabel="通知记录"
            caption="通知记录，包含事件、对象、渠道、结果、尝试次数、耗时与原因"
            testId="notification-logs-table"
          />
          {notifyListFooter({
            visible: rows.length,
            total,
            maxReached,
            canShowMore,
            onShowMore: () => void query.fetchNextPage(),
          })}
        </div>
      )}
      <p className="text-meta text-muted">
        列表最多显示 100 条，服务端保留 {query.data?.retentionDays ?? 30}{' '}
        天。显示更多会按页请求接口。
      </p>
    </div>
  );
}
