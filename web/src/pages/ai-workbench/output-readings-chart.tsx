/**
 * 看板读数单指标块（Phase 3 批 3，02-ui §4.3.2）：line / bar 用 LazyChartBody（既有
 * 唯一 Recharts 引入点，line connectNulls=false 断点、bar 缺桶留空位），stat 用文字块；
 * 每指标一块、不叠加不同量纲；缺数据不补零；数值千分位、单位只取 display.unit。
 */
import * as React from 'react';
import { LazyChartBody } from '@/components/common/lazy-chart-body';
import { formatNumber } from '@/lib/format';
import { readingsTickLabel } from './workbench-model';
import { readingsAriaLabel, type ReadingsMetricView } from './output-readings-model';

export interface ReadingsChartProps {
  view: ReadingsMetricView;
  index: number;
  chart: 'line' | 'bar' | 'stat';
  windowLabel: string;
  unit: string;
  granularityMs: number;
  coverageNote: string | null;
}

export function ChartTitle({ label, unit }: { label: string; unit: string }): React.ReactElement {
  return (
    <p className="mb-1 text-meta text-text-soft">
      {label}
      {unit === '' ? '' : ` · ${unit}`}
    </p>
  );
}

/** 服务端覆盖说明（保留期不足等；不自行推算日期）。 */
function CoverageNote({ note }: { note: string | null }): React.ReactElement | null {
  if (note === null || note === '') return null;
  return (
    <p className="mt-1 text-hint text-dim" data-testid="output-readings-coverage">
      {note}
    </p>
  );
}

export function MissingBlock({
  label,
  unit,
  coverageNote,
}: {
  label: string;
  unit: string;
  coverageNote: string | null;
}): React.ReactElement {
  return (
    <div data-testid="output-readings-missing">
      <ChartTitle label={label} unit={unit} />
      <div className="flex h-[150px] items-center justify-center rounded-sm border border-border-soft bg-surface-sunken text-meta text-muted min-[720px]:h-[180px]">
        缺数据
      </div>
      <CoverageNote note={coverageNote} />
    </div>
  );
}

function StatBlock({
  view,
  windowLabel,
  unit,
  coverageNote,
}: {
  view: ReadingsMetricView;
  windowLabel: string;
  unit: string;
  coverageNote: string | null;
}): React.ReactElement {
  const summary = view.summary;
  return (
    <div
      role="group"
      aria-label={readingsAriaLabel(view, windowLabel, unit)}
      data-testid="output-readings-stat"
    >
      <p className="text-meta text-muted">{view.label}</p>
      <p className="text-title font-semibold text-text num">
        {summary === null ? '—' : formatNumber(summary.total)}
        {unit === '' ? null : <span className="ml-1 text-meta font-normal text-muted">{unit}</span>}
      </p>
      <p className="text-meta text-muted">
        峰值 {summary === null ? '—' : formatNumber(summary.peak)} · 谷值{' '}
        {summary === null ? '—' : formatNumber(summary.trough)}
      </p>
      {view.partialMissing ? (
        <p className="mt-1 text-hint text-dim" data-testid="output-readings-partial">
          有 {view.missingPoints} 个时段缺数据
        </p>
      ) : null}
      <CoverageNote note={coverageNote} />
    </div>
  );
}

function GraphBlock(
  props: Omit<ReadingsChartProps, 'chart'> & { chart: 'line' | 'bar' },
): React.ReactElement {
  const { view, index, chart, windowLabel, unit, granularityMs, coverageNote } = props;
  const data = view.points.map((point) => ({
    label: readingsTickLabel(point.at, granularityMs),
    value: point.value,
  }));
  const tone = ((index % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6;
  return (
    <div className="min-w-0">
      <ChartTitle label={view.label} unit={unit} />
      <div className="h-[150px] w-full min-w-0 min-[720px]:h-[180px]">
        <LazyChartBody
          data={data}
          series={[{ key: 'value', label: view.label, tone }]}
          type={chart}
          xKey="label"
          ariaLabel={readingsAriaLabel(view, windowLabel, unit)}
        />
      </div>
      {view.partialMissing ? (
        <p className="mt-1 text-hint text-dim" data-testid="output-readings-partial">
          有 {view.missingPoints} 个时段缺数据
        </p>
      ) : null}
      <CoverageNote note={coverageNote} />
    </div>
  );
}

export function OutputReadingsChart(props: ReadingsChartProps): React.ReactElement {
  const { view, chart, unit, windowLabel, coverageNote } = props;
  if (view.wholeMissing) {
    return <MissingBlock label={view.label} unit={unit} coverageNote={coverageNote} />;
  }
  if (chart === 'stat') {
    return (
      <StatBlock view={view} windowLabel={windowLabel} unit={unit} coverageNote={coverageNote} />
    );
  }
  return <GraphBlock {...props} chart={chart} />;
}
