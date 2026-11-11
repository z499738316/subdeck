import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import type { ChartSeries } from './chart-panel';
import { cn } from '@/lib/utils';

export function ChartDataTable({
  data,
  series,
  xKey,
}: {
  data: Record<string, unknown>[];
  series: ChartSeries[];
  xKey: string;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <div className="mt-2 border-t border-border-soft pt-2">
      <button
        type="button"
        className="inline-flex min-h-8 items-center gap-1 text-label text-muted hover:text-text"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="chart-data-table"
      >
        <ChevronDown
          aria-hidden
          className={cn('size-3.5 transition-transform', open && 'rotate-180')}
        />
        数据表
      </button>
      {open ? (
        <div className="sd-scroll-x mt-1">
          <table className="w-full min-w-[480px] text-meta">
            <thead>
              <tr className="border-b border-border-soft text-left text-muted">
                <th scope="col" className="py-1 pr-2 font-medium">
                  {xKey}
                </th>
                {series.map((item) => (
                  <th key={item.key} scope="col" className="py-1 pr-2 text-right font-medium">
                    {item.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-border-soft last:border-b-0">
                  <td className="py-1 pr-2 font-mono text-text-soft">{String(row[xKey] ?? '—')}</td>
                  {series.map((item) => (
                    <td key={item.key} className="py-1 pr-2 text-right font-mono text-text num">
                      {String(row[item.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
