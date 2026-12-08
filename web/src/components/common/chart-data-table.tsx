import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import type { ChartSeries } from './chart-panel';
import { cn } from '@/lib/utils';

function renderDataTable({
  data,
  series,
  xKey,
  caption,
}: {
  data: Record<string, unknown>[];
  series: ChartSeries[];
  xKey: string;
  caption?: string;
}) {
  return (
    <div className="sd-scroll-x mt-1">
      <table className="w-full min-w-[480px] text-meta">
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead>
          <tr className="border-b border-border-soft text-left text-muted">
            <th scope="col" className="py-1.5 pr-2 font-medium">
              {xKey}
            </th>
            {series.map((item) => (
              <th key={item.key} scope="col" className="py-1.5 pr-2 text-right font-medium">
                {item.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-b border-border-soft last:border-b-0">
              <td className="py-1.5 pr-2 font-mono text-text-soft">{String(row[xKey] ?? '—')}</td>
              {series.map((item) => (
                <td key={item.key} className="py-1.5 pr-2 text-right font-mono text-text num">
                  {String(row[item.key] ?? '—')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ChartDataTable({
  data,
  series,
  xKey,
  caption,
}: {
  data: Record<string, unknown>[];
  series: ChartSeries[];
  xKey: string;
  caption?: string;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <div className="mt-2 border-t border-border-soft pt-2">
      {/* 命中区 = 按钮（<900 抬到 --tap-min，负 margin 抵消）；视觉与焦点环在内层 32px 行。 */}
      <button
        type="button"
        className="group/hit inline-flex items-center text-label text-muted hover:text-text max-lg:focus-visible:outline-none! max-lg:-my-[calc((var(--tap-min)-32px)/2)] max-lg:min-h-[var(--tap-min)]"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="chart-data-table"
      >
        <span className="inline-flex min-h-8 items-center gap-1 max-lg:group-focus-visible/hit:outline-2 max-lg:group-focus-visible/hit:outline-offset-2 max-lg:group-focus-visible/hit:outline-focus">
          <ChevronDown
            aria-hidden
            className={cn('size-3.5 transition-transform', open && 'rotate-180')}
          />
          数据表
        </span>
      </button>
      {open ? renderDataTable({ data, series, xKey, caption }) : null}
    </div>
  );
}
