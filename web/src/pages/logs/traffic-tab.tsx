import type { ColumnDef } from '@tanstack/react-table';
import { Activity, AlertTriangle, ArrowDownUp, Gauge, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ChartPanel } from '@/components/common/chart-panel';
import { DataTable } from '@/components/common/data-table';
import type { dataTableFeatures } from '@/components/common/data-table-features';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { PageToolbar, StatStrip } from '@/components/common/page-toolbar';
import { SectionPanel } from '@/components/common/section-panel';
import { TypeBadge } from '@/components/common/type-badge';
import { formatBytes, formatDateTime, formatNumber, formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';
import { accessKindLabel, rangeLabel, TRAFFIC_RANGES, type TrafficRange } from './logs-labels';
import { useTraffic } from './logs-queries';
import { filterPatch, useLogsSearch, useTabRangeCleanup } from './logs-url';
import type { TrafficData, TrafficPoint, TrafficTarget } from './traffic-model';
import { RangeChips } from './range-chips';

type TargetColumn = ColumnDef<typeof dataTableFeatures, TrafficTarget>;

function peakOf(points: TrafficPoint[], key: 'requests' | 'bytes'): TrafficPoint | null {
  let best: TrafficPoint | null = null;
  for (const point of points) {
    if (!best || point[key] > best[key]) best = point;
  }
  return best;
}

function TrafficStats({ data }: { data: TrafficData }) {
  const { totals } = data;
  const failRate = totals.requests ? totals.errors / totals.requests : 0;
  const avgBytes = totals.requests ? totals.bytes / totals.requests : 0;
  return (
    <StatStrip
      ariaLabel="流量统计读数"
      items={[
        {
          key: 'requests',
          label: '请求总数',
          value: formatNumber(totals.requests),
          hint: `覆盖 ${formatNumber(totals.targets)} 个目标`,
          icon: Activity,
        },
        {
          key: 'bytes',
          label: '总流量',
          value: formatBytes(totals.bytes),
          hint: '响应内容估算',
          icon: ArrowDownUp,
        },
        {
          key: 'errors',
          label: '失败请求',
          value: formatNumber(totals.errors),
          hint: `失败率 ${formatPercent(failRate * 100)}`,
          tone: totals.errors ? 'danger' : 'success',
          icon: AlertTriangle,
        },
        {
          key: 'avg',
          label: '平均流量',
          value: formatBytes(avgBytes),
          hint: '每次请求',
          icon: Gauge,
        },
      ]}
    />
  );
}

function TrafficCharts({ data }: { data: TrafficData }) {
  const requests = data.series.map((point) => ({ ...point }));
  const traffic = data.series.map((point) => ({ ...point }));
  const requestPeak = peakOf(data.series, 'requests');
  const bytePeak = peakOf(data.series, 'bytes');
  const range = rangeLabel(data.range);
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      <ChartPanel
        title="请求趋势"
        testId="chart-requests"
        className="p-4 md:p-6"
        data={requests}
        series={[{ key: 'requests', label: '请求' }]}
        summary={
          <>
            {range}内共 {formatNumber(data.totals.requests)} 次
            {requestPeak
              ? `，峰值 ${formatNumber(requestPeak.requests)} 次（${requestPeak.label}）`
              : ''}
          </>
        }
        range={range}
        empty={`${range}内没有公开入口请求。`}
        height={300}
      />
      <ChartPanel
        title="流量趋势"
        testId="chart-traffic"
        className="p-4 md:p-6"
        data={traffic}
        series={[{ key: 'bytes', label: '流量' }]}
        type="bar"
        summary={
          <>
            总计 {formatBytes(data.totals.bytes)}
            {bytePeak ? `，峰值 ${formatBytes(bytePeak.bytes)}（${bytePeak.label}）` : ''}
          </>
        }
        range={range}
        empty={`${range}内没有流量记录。`}
        height={300}
      />
    </div>
  );
}

function BreakdownRows({
  rows,
}: {
  rows: { key: string; label: string; requests: number; bytes: number }[];
}) {
  if (!rows.length) return <p className="text-meta text-muted">当前范围还没有记录。</p>;
  const max = Math.max(1, ...rows.map((row) => row.requests));
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((row) => (
        <li key={row.key} className="grid grid-cols-[minmax(90px,1fr)_2fr_auto] items-center gap-2">
          <span className="truncate text-meta text-text-soft">{row.label}</span>
          <span className="h-1.5 overflow-hidden rounded-xs bg-surface-active" aria-hidden>
            <span
              className="block h-full rounded-xs bg-accent"
              style={{ width: `${(row.requests / max) * 100}%` }}
            />
          </span>
          <span className="whitespace-nowrap font-mono text-meta text-text num">
            {formatNumber(row.requests)}
            <span className="ml-1.5 text-dim">{formatBytes(row.bytes)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function TrafficBreakdowns({ data }: { data: TrafficData }) {
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      <SectionPanel title="调用类型" meta="公开入口">
        <BreakdownRows
          rows={data.kinds.map((item) => ({
            key: item.kind,
            label: accessKindLabel(item.kind),
            requests: item.requests,
            bytes: item.bytes,
          }))}
        />
      </SectionPanel>
      <SectionPanel title="输出格式" meta="订阅格式 / AI 端点">
        <BreakdownRows
          rows={data.variants.map((item) => ({
            key: `${item.kind}:${item.variant}`,
            label: `${accessKindLabel(item.kind)} · ${item.variant || '默认'}`,
            requests: item.requests,
            bytes: item.bytes,
          }))}
        />
      </SectionPanel>
    </div>
  );
}

function targetSubtitle(target: TrafficTarget): string {
  return target.slug ? `/${target.slug}` : '';
}

const targetColumns: TargetColumn[] = [
  {
    header: '目标',
    meta: { mobileLabel: '目标' },
    cell: ({ row }) => (
      <div className="min-w-0">
        <div className="truncate text-label font-semibold text-text">
          {row.original.targetName || '—'}
        </div>
        <div className="truncate font-mono text-meta text-muted">
          {targetSubtitle(row.original) || accessKindLabel(row.original.kind)}
        </div>
      </div>
    ),
  },
  {
    header: '类型',
    meta: { mobileLabel: '类型', hideOnMobile: true },
    cell: ({ row }) => (
      <TypeBadge code={row.original.kind} label={accessKindLabel(row.original.kind)} mono={false} />
    ),
  },
  {
    header: '请求',
    meta: { mobileLabel: '请求', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text num">
        {formatNumber(row.original.requests)}
      </span>
    ),
  },
  {
    header: '流量',
    meta: { mobileLabel: '流量', align: 'right' },
    cell: ({ row }) => (
      <span className="font-mono text-meta text-text-soft num">
        {formatBytes(row.original.bytes)}
      </span>
    ),
  },
  {
    header: '失败',
    meta: { mobileLabel: '失败', align: 'right' },
    cell: ({ row }) => (
      <span
        className={cn('font-mono text-meta num', row.original.errors ? 'text-danger' : 'text-dim')}
      >
        {formatNumber(row.original.errors)}
      </span>
    ),
  },
  {
    header: '最近',
    meta: { mobileLabel: '最近', align: 'right', hideOnMobile: true },
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-meta text-muted">
        {row.original.lastAt ? formatDateTime(row.original.lastAt) : '—'}
      </span>
    ),
  },
];

function TargetTable({ targets }: { targets: TrafficTarget[] }) {
  return (
    <SectionPanel
      title="热门目标"
      meta={`显示前 ${Math.min(12, targets.length)} 个`}
      bodyClassName="p-0"
    >
      <DataTable
        columns={targetColumns}
        data={targets.slice(0, 12)}
        getRowId={(row) => `${row.kind}-${row.targetType}-${row.targetId ?? row.slug}`}
        empty={<span className="text-meta text-muted">当前范围没有公开入口目标。</span>}
        ariaLabel="热门目标"
        caption="热门目标，包含请求、流量、失败与最近访问"
        testId="traffic-targets"
      />
    </SectionPanel>
  );
}

function TrafficDataView({ data }: { data: TrafficData }) {
  return (
    <div className="flex flex-col gap-6">
      <TrafficStats data={data} />
      <TrafficCharts data={data} />
      <TrafficBreakdowns data={data} />
      <TargetTable targets={data.targets} />
      <p className="text-meta text-muted">
        只统计公开入口，不含 subdeck 操作；AI Token 请看「AI 消耗」。
      </p>
    </div>
  );
}

export function TrafficTab() {
  const { params, patch } = useLogsSearch();
  const resolved = useTabRangeCleanup('traffic', params, patch);
  const range = (resolved.range ?? '24h') as TrafficRange;
  const query = useTraffic(range, resolved.owned);
  const onRange = (next: TrafficRange) =>
    patch(filterPatch({ range: next === '24h' ? null : next }));

  return (
    <div className="flex flex-col gap-6" data-testid="tab-traffic">
      <PageToolbar ariaLabel="流量筛选">
        <RangeChips value={range} options={TRAFFIC_RANGES} onChange={onRange} />
        <span className="text-meta text-muted">
          {query.data ? `共 ${formatNumber(query.data.totals.requests)} 次请求` : '正在读取'}
        </span>
        <div className="flex-1" />
        <Button
          variant="secondary"
          size="lg"
          loading={query.isFetching}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
          aria-label="刷新流量统计"
        >
          <RefreshCw aria-hidden className="size-4" />
          刷新
        </Button>
      </PageToolbar>
      {query.isLoading ? <LoadingState variant="chart" label="正在读取流量统计" /> : null}
      {query.isError ? (
        <ErrorState
          title="流量统计加载失败"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {query.data ? <TrafficDataView data={query.data} /> : null}
    </div>
  );
}
