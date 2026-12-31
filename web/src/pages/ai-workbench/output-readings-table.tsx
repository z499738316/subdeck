/**
 * 看板读数「数据表」页签（Phase 3 批 3；4.38.0 遗留清尾 U4）：5 列汇总表（每指标一行，不动）
 * + 其下每指标一张「时段｜数值」逐桶明细表（≤30 行；null →「— · 缺数据」不补零；
 * 整窗缺沿「缺数据」占位；sd-scroll-x 横滚不撑破抽屉；summary 空三列「—」）。
 */
import * as React from 'react';
import { formatNumber } from '@/lib/format';
import { isControlledMetricKey } from './workbench-model';
import { detailRows, detailTruncated, type ReadingsMetricView } from './output-readings-model';
import { ChartTitle, MissingBlock } from './output-readings-chart';

export interface OutputReadingsTableProps {
  metrics: ReadingsMetricView[];
  windowLabel: string;
  unit: string;
  granularityMs: number;
  coverageNote: string | null;
}

function DetailValue({ value, unit }: { value: number | null; unit: string }) {
  if (value === null) {
    return (
      <>
        <span className="text-muted">—</span>
        <span className="text-dim"> · 缺数据</span>
      </>
    );
  }
  return (
    <>
      {formatNumber(value)}
      {unit === '' ? null : ` ${unit}`}
    </>
  );
}

function DetailTable({
  metric,
  unit,
  rows,
  dataMetric,
}: {
  metric: ReadingsMetricView;
  unit: string;
  rows: ReturnType<typeof detailRows>;
  dataMetric: string;
}): React.ReactElement {
  return (
    <div className="sd-scroll-x">
      <table
        className="w-full border-collapse text-meta"
        data-testid="output-readings-detail-table"
        data-metric={dataMetric}
      >
        <caption className="sr-only">{metric.label} 逐桶明细</caption>
        <thead>
          <tr className="border-b border-border-soft text-left text-muted">
            <th scope="col" className="py-1 pr-2 font-medium">
              时段
            </th>
            <th scope="col" className="py-1 text-right font-medium">
              数值
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-b border-border-soft last:border-b-0">
              <th scope="row" className="py-1 pr-2 text-left font-normal text-text">
                {row.label}
              </th>
              <td className="py-1 text-right font-mono text-text num">
                <DetailValue value={row.value} unit={unit} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DetailBlock({
  metric,
  index,
  unit,
  granularityMs,
  coverageNote,
}: {
  metric: ReadingsMetricView;
  index: number;
  unit: string;
  granularityMs: number;
  coverageNote: string | null;
}): React.ReactElement {
  if (metric.wholeMissing) {
    return <MissingBlock label={metric.label} unit={unit} coverageNote={coverageNote} />;
  }
  const dataMetric = isControlledMetricKey(metric.key) ? metric.key : String(index);
  return (
    <div data-testid="output-readings-detail-block" data-metric={dataMetric}>
      <ChartTitle label={metric.label} unit={unit} />
      <DetailTable
        metric={metric}
        unit={unit}
        rows={detailRows(metric, granularityMs)}
        dataMetric={dataMetric}
      />
      {detailTruncated(metric) ? (
        <p
          className="mt-1 text-hint text-dim"
          data-testid="output-readings-detail-truncated"
          data-metric={dataMetric}
        >
          仅显示前 30 个时段
        </p>
      ) : null}
    </div>
  );
}

function SummaryTable({
  metrics,
  windowLabel,
  unit,
}: {
  metrics: ReadingsMetricView[];
  windowLabel: string;
  unit: string;
}): React.ReactElement {
  return (
    <div data-testid="output-readings-table">
      {unit === '' ? null : <p className="mb-1 text-hint text-dim">单位：{unit}</p>}
      <div className="sd-scroll-x">
        <table className="w-full min-w-[320px] border-collapse text-meta">
          <caption className="sr-only">{windowLabel} 读数汇总</caption>
          <thead>
            <tr className="border-b border-border-soft text-left text-muted">
              <th scope="col" className="py-1 pr-2 font-medium">
                指标
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium">
                合计
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium">
                峰值
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium">
                谷值
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                缺数据时段数
              </th>
            </tr>
          </thead>
          <tbody>
            {metrics.map((metric) => (
              <tr key={metric.key} className="border-b border-border-soft last:border-b-0">
                <th scope="row" className="py-1 pr-2 text-left font-normal text-text">
                  {metric.label}
                </th>
                <td className="py-1 pr-2 text-right font-mono text-text num">
                  {metric.summary === null ? '—' : formatNumber(metric.summary.total)}
                </td>
                <td className="py-1 pr-2 text-right font-mono text-text num">
                  {metric.summary === null ? '—' : formatNumber(metric.summary.peak)}
                </td>
                <td className="py-1 pr-2 text-right font-mono text-text num">
                  {metric.summary === null ? '—' : formatNumber(metric.summary.trough)}
                </td>
                <td className="py-1 text-right font-mono text-text num">{metric.missingPoints}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function OutputReadingsTable({
  metrics,
  windowLabel,
  unit,
  granularityMs,
  coverageNote,
}: OutputReadingsTableProps): React.ReactElement {
  return (
    <div>
      <SummaryTable metrics={metrics} windowLabel={windowLabel} unit={unit} />
      <div className="mt-4 space-y-4" data-testid="output-readings-detail">
        {metrics.map((metric, index) => (
          <DetailBlock
            key={metric.key}
            metric={metric}
            index={index}
            unit={unit}
            granularityMs={granularityMs}
            coverageNote={coverageNote}
          />
        ))}
      </div>
    </div>
  );
}
