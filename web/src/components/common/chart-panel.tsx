import * as React from 'react';
import { EmptyState } from './empty-state';
import { ChartBody, type ChartCurve, type ChartYDomain } from './chart-body';
import { ChartDataTable } from './chart-data-table';
import { cn } from '@/lib/utils';

export interface ChartSeries {
  key: string;
  label: string;
  tone?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  stackId?: string;
}

export interface ChartPanelProps {
  title: string;
  summary?: React.ReactNode;
  data: ReadonlyArray<Record<string, unknown>>;
  series: ChartSeries[];
  type?: 'bar' | 'line' | 'stackedBar';
  range?: string;
  empty?: React.ReactNode;
  table?: boolean;
  height?: number;
  className?: string;
  xKey?: string;
  testId?: string;
  /** 仅 line；默认 monotone。 */
  curve?: ChartCurve;
  /** 百分比组固定 [0,100]；默认 auto。 */
  yDomain?: ChartYDomain;
  /** 有数据时把图表容器设为 role="img" 并提供文本替代。 */
  chartAriaLabel?: string;
}

export function ChartPanel({
  title,
  summary,
  data,
  series,
  type = 'bar',
  range,
  empty,
  table = true,
  height,
  className,
  xKey = 'label',
  testId,
  curve,
  yDomain,
  chartAriaLabel,
}: ChartPanelProps) {
  const chartData = data as Record<string, unknown>[];
  const hasData = chartData.length > 0;
  // min-w-0：面板常作 grid/flex 子项，展开的数据表（min-w-[480px]）只能在自身 sd-scroll-x 里横滚，
  // 不能把面板和页面撑出横向溢出（S2-d，390 宽日志页）。
  return (
    <section
      aria-label={title}
      className={cn('sd-panel min-w-0 p-6 max-md:p-4', className)}
      data-testid={testId}
    >
      <ChartHeader title={title} summary={summary} range={range} />
      {!hasData ? (
        <div data-testid="chart-empty">
          <EmptyState
            compact
            title="暂无数据"
            description={empty || '当前范围没有可展示的记录。'}
          />
        </div>
      ) : (
        <>
          <div
            className={cn('sd-chart', !height && 'h-[300px] max-md:h-[220px]')}
            style={height ? { height } : undefined}
            data-testid={testId ? `${testId}-canvas` : undefined}
            {...(chartAriaLabel ? { role: 'img', 'aria-label': chartAriaLabel } : {})}
          >
            <ChartBody
              data={chartData}
              series={series}
              type={type}
              xKey={xKey}
              curve={curve}
              yDomain={yDomain}
            />
          </div>
          {table ? <ChartDataTable data={chartData} series={series} xKey={xKey} /> : null}
        </>
      )}
    </section>
  );
}

function ChartHeader({
  title,
  summary,
  range,
}: {
  title: string;
  summary?: React.ReactNode;
  range?: string;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="text-title-sm font-semibold text-text">{title}</h3>
        {summary ? <div className="mt-0.5 text-meta text-muted">{summary}</div> : null}
      </div>
      {range ? <span className="font-mono text-meta text-dim">{range}</span> : null}
    </div>
  );
}
