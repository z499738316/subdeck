import { useMemo, type ReactNode } from 'react';
import type { MonitorChartPoint } from '../monitor-types';
import { LazyChartBody } from '@/components/common/lazy-chart-body';
import { ChartDataTable } from '@/components/common/chart-data-table';
import type { ChartSeries } from '@/components/common/chart-types';
import {
  bucketResponsePoints,
  responseChartAriaLabel,
  responseChartRows,
  responseSummaryText,
  responseTableRows,
  summarizeResponseBuckets,
  type ResponseBucket,
  type ResponseSummary,
} from './response-curve';

const SERIES: ChartSeries[] = [{ key: '响应 ms', label: '响应 ms', tone: 1 }];
const X_KEY = '时间';

function ResponseChartHeading() {
  return (
    <div className="msv-detail-section-head">
      <h4 className="msv-detail-section-title">响应时间（24 小时）</h4>
      <span className="msv-detail-section-meta">5 分钟粒度</span>
    </div>
  );
}

function ResponseChartLoading() {
  return (
    <section className="msv-detail-section" aria-label="响应时间曲线">
      <ResponseChartHeading />
      <div
        role="status"
        aria-busy="true"
        aria-label="正在加载响应曲线"
        className="msv-chart msv-chart-empty"
      >
        正在加载…
      </div>
    </section>
  );
}

function ResponseChartPlaceholder({
  ariaLabel,
  children,
}: {
  ariaLabel: string;
  children: ReactNode;
}) {
  return (
    <div
      role="img"
      aria-label={ariaLabel}
      className="msv-chart msv-chart-empty"
      data-testid="monitor-detail-chart"
    >
      {children}
    </div>
  );
}

function ResponseChartContent({
  buckets,
  summary,
  ariaLabel,
}: {
  buckets: ResponseBucket[];
  summary: ResponseSummary;
  ariaLabel: string;
}) {
  return (
    <>
      <p className="mb-1 text-meta text-muted" data-testid="monitor-chart-summary">
        {responseSummaryText(summary)}
      </p>
      <div className="msv-chart" data-testid="monitor-detail-chart">
        <LazyChartBody
          data={responseChartRows(buckets)}
          series={SERIES}
          type="line"
          xKey={X_KEY}
          ariaLabel={ariaLabel}
        />
      </div>
      <ChartDataTable data={responseTableRows(buckets)} series={SERIES} xKey={X_KEY} />
    </>
  );
}

/** 24h 响应时间曲线：桶内平均、缺失桶断线；文本替代 + 数据表（02-ui §6.9）。 */
export function MonitorResponseChart({
  points,
  now,
  loading = false,
}: {
  points: MonitorChartPoint[];
  now: number;
  loading?: boolean;
}) {
  const buckets = useMemo(() => bucketResponsePoints(points, now), [points, now]);
  const summary = useMemo(() => summarizeResponseBuckets(buckets), [buckets]);
  const ariaLabel = responseChartAriaLabel(summary);

  if (loading) return <ResponseChartLoading />;

  return (
    <section className="msv-detail-section" aria-label="响应时间曲线">
      <ResponseChartHeading />
      {summary.state === 'empty' ? (
        <ResponseChartPlaceholder ariaLabel={ariaLabel}>暂无最近数据</ResponseChartPlaceholder>
      ) : summary.state === 'accumulating' ? (
        <ResponseChartPlaceholder ariaLabel={ariaLabel}>正在积累数据</ResponseChartPlaceholder>
      ) : (
        <ResponseChartContent buckets={buckets} summary={summary} ariaLabel={ariaLabel} />
      )}
    </section>
  );
}
