/**
 * 看板读数「数据表」页签（Phase 3 批 3，02-ui §4.3.4）：5 列汇总表（每指标一行），
 * sd-scroll-x 横滚不撑破抽屉；summary 空三列「—」、缺数据时段数 = null 点数。
 */
import * as React from 'react';
import { formatNumber } from '@/lib/format';
import type { ReadingsMetricView } from './output-readings-model';

export interface OutputReadingsTableProps {
  metrics: ReadingsMetricView[];
  windowLabel: string;
  unit: string;
}

export function OutputReadingsTable({
  metrics,
  windowLabel,
  unit,
}: OutputReadingsTableProps): React.ReactElement {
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
