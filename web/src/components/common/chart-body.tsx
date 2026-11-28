import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ChartSeries } from './chart-panel';

function colorFor(series: ChartSeries, index: number): string {
  const tone = series.tone ?? (((index % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
  return `var(--color-chart-${tone})`;
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number | string; color?: string }[];
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-sm border border-border-strong bg-surface-raised px-2 py-1.5 shadow-pop">
      <div className="mb-1 font-mono text-meta text-muted">{String(label ?? '')}</div>
      {payload.map((entry, index) => (
        <div
          key={`${entry.name}-${index}`}
          className="flex items-center justify-between gap-3 text-meta"
        >
          <span className="flex items-center gap-1 text-text-soft">
            <span
              aria-hidden
              className="size-1.5 rounded-[1px]"
              style={{ background: entry.color }}
            />
            {entry.name}
          </span>
          <span className="font-mono text-text num">{String(entry.value ?? '')}</span>
        </div>
      ))}
    </div>
  );
}

function ChartAxis({ xKey }: { xKey: string }) {
  return (
    <>
      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-chart-grid)" vertical={false} />
      <XAxis
        dataKey={xKey}
        tick={{ fontSize: 12 }}
        tickLine={false}
        axisLine={{ stroke: 'var(--color-border)' }}
      />
      <YAxis tick={{ fontSize: 12 }} tickLine={false} axisLine={false} width={48} />
      <Tooltip content={<ChartTooltip />} cursor={{ fill: 'var(--color-surface-hover)' }} />
    </>
  );
}

export function ChartBody({
  data,
  series,
  type,
  xKey,
}: {
  data: Record<string, unknown>[];
  series: ChartSeries[];
  type: 'bar' | 'line' | 'stackedBar';
  xKey: string;
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      {type === 'line' ? (
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
          <ChartAxis xKey={xKey} />
          {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 13 }} /> : null}
          {series.map((item, index) => (
            <Line
              key={item.key}
              type="monotone"
              dataKey={item.key}
              name={item.label}
              stroke={colorFor(item, index)}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      ) : (
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
          <ChartAxis xKey={xKey} />
          {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 13 }} /> : null}
          {series.map((item, index) => (
            <Bar
              key={item.key}
              dataKey={item.key}
              name={item.label}
              stackId={type === 'stackedBar' ? item.stackId || 'stack' : undefined}
              fill={colorFor(item, index)}
              radius={[2, 2, 0, 0]}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      )}
    </ResponsiveContainer>
  );
}
