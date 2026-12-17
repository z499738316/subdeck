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
import type { ChartCurve, ChartSeries, ChartYDomain } from './chart-types';

export type { ChartCurve, ChartYDomain } from './chart-types';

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

function ChartAxis({ xKey, yDomain }: { xKey: string; yDomain?: ChartYDomain }) {
  return (
    <>
      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-chart-grid)" vertical={false} />
      <XAxis
        dataKey={xKey}
        tick={{ fontSize: 12 }}
        tickLine={false}
        axisLine={{ stroke: 'var(--color-border)' }}
      />
      <YAxis
        tick={{ fontSize: 12 }}
        tickLine={false}
        axisLine={false}
        width={48}
        domain={yDomain ?? ['auto', 'auto']}
      />
      <Tooltip content={<ChartTooltip />} cursor={{ fill: 'var(--color-surface-hover)' }} />
    </>
  );
}

export interface ChartBodyProps {
  data: Record<string, unknown>[];
  series: ChartSeries[];
  type: 'bar' | 'line' | 'stackedBar';
  xKey: string;
  /** 仅 line 生效；默认 monotone 保持既有调用不变。 */
  curve?: ChartCurve;
  /** 百分比组固定 [0,100]；默认 auto。 */
  yDomain?: ChartYDomain;
  /** 有值时渲染为 role="img" 并提供文本替代（加载/错误态不挂在 role=img 内）。 */
  ariaLabel?: string;
}

export function ChartBody({
  data,
  series,
  type,
  xKey,
  curve = 'monotone',
  yDomain,
  ariaLabel,
}: ChartBodyProps) {
  // 只有单个数据点时显示点标记，避免“有摘要但图上空白”。
  const showDot = data.length === 1;
  return (
    <div className="h-full w-full" {...(ariaLabel ? { role: 'img', 'aria-label': ariaLabel } : {})}>
      <ResponsiveContainer width="100%" height="100%">
        {type === 'line' ? (
          <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
            <ChartAxis xKey={xKey} yDomain={yDomain} />
            {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 13 }} /> : null}
            {series.map((item, index) => (
              <Line
                key={item.key}
                type={curve}
                dataKey={item.key}
                name={item.label}
                stroke={colorFor(item, index)}
                strokeWidth={2}
                dot={showDot ? { r: 3 } : false}
                isAnimationActive={false}
                connectNulls={false}
              />
            ))}
          </LineChart>
        ) : (
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
            <ChartAxis xKey={xKey} yDomain={yDomain} />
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
    </div>
  );
}
