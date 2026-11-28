import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CardIconAction } from '@/components/common/card-frame';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { StatReadout } from '@/components/common/stat-readout';
import { api } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import {
  normalizeSubscriptionChecks,
  type SubscriptionChecksView,
} from './subscription-check-model';
import { SubscriptionCheckTable } from './subscription-check-table';

function SubscriptionSummary({ data }: { data: SubscriptionChecksView }) {
  const { summary } = data;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      <StatReadout label="订阅总数" value={summary.total} />
      <StatReadout label="正常" value={summary.ok} tone="success" />
      <StatReadout
        label="失败"
        value={summary.failed}
        tone={summary.failed ? 'danger' : 'default'}
      />
      <StatReadout
        label="流量预警"
        value={summary.flowWarn}
        tone={summary.flowWarn ? 'warn' : 'default'}
      />
      <StatReadout
        label="即将到期"
        value={summary.expireWarn}
        tone={summary.expireWarn ? 'warn' : 'default'}
      />
      <StatReadout label="未体检" value={summary.never} />
    </div>
  );
}

function SubscriptionContent({ data }: { data: SubscriptionChecksView }) {
  return (
    <div className="flex flex-col gap-3">
      {!data.engineReady ? (
        <p className="rounded-sm border border-warn/40 bg-warn-soft px-2.5 py-2 text-meta text-warn">
          订阅引擎未就绪，体检数据可能不完整；请先到「聚合配置 · 代理订阅」检查引擎状态。
        </p>
      ) : null}
      <SubscriptionSummary data={data} />
      {data.items.length ? (
        <SubscriptionCheckTable items={data.items} />
      ) : (
        <EmptyState
          title="暂无代理订阅。"
          description="点击右上角 + 新建代理订阅；编辑在聚合配置中维护。"
          primary={
            <Button asChild size="sm" variant="secondary">
              <Link to="/aggregates?kind=substore">前往聚合配置</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

export function SubscriptionChecksPanel() {
  const query = useQuery({
    queryKey: queryKeys.subscriptionChecks,
    queryFn: () => api.subscriptionChecks(),
    retry: false,
    // 与资源页订阅 Query 同缓存；避免面板挂载时把刚取到的数据判为过期再请求一次。
    staleTime: 60_000,
  });
  const data = query.data ? normalizeSubscriptionChecks(query.data) : null;
  return (
    <SectionPanel
      title="代理订阅体检"
      meta={
        data?.lastCheckedAt
          ? `最近体检 ${formatRelative(data.lastCheckedAt)} · ${formatDateTime(data.lastCheckedAt)}`
          : '只读概览'
      }
      actions={
        <CardIconAction
          label="刷新代理订阅体检"
          hint="刷新"
          icon={RefreshCw}
          variant="secondary"
          loading={query.isFetching}
          onClick={() => void query.refetch()}
          testId="action-refresh-subscription-checks"
        />
      }
    >
      <div data-testid="subscription-checks-panel">
        {query.isPending ? (
          <div data-testid="state-loading">
            <LoadingState variant="table" label="正在加载订阅体检" />
          </div>
        ) : null}
        {query.error ? (
          <div data-testid="state-error">
            <ErrorState
              title="订阅体检读取失败"
              error={query.error}
              onRetry={() => void query.refetch()}
            />
          </div>
        ) : null}
        {data ? <SubscriptionContent data={data} /> : null}
      </div>
    </SectionPanel>
  );
}
