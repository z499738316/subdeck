/**
 * 看板「读数」分区（Phase 3 批 3，02-ui §4.3）：取数条件三合一（打开抽屉 && 启用 &&
 * 看板组件由调用方保证）；停用不请求；窗口聚焦重取（全局默认）、不定时轮询；
 * 空数据不是错误；缺数据文案以服务端 coverageNote 为准；无输入框 / 查询参数 / 导出复制。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { ChartLoadingPlaceholder } from '@/components/common/lazy-chart-body';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatRelative } from '@/lib/format';
import { rangeLabel } from './workbench-model';
import { OutputReadingsChart } from './output-readings-chart';
import { OutputReadingsTable } from './output-readings-table';
import { buildMetricViews, type ReadingsMetricView } from './output-readings-model';
import { useOutputReadings, type OutputReadings } from './use-outputs';

export interface OutputReadingsProps {
  outputId: number;
  /** 产出是否启用：停用的看板组件不请求读数。 */
  enabled: boolean;
  definition: unknown;
  /** 外部标题 id（看板卡 h3）：传入时不渲染内部 h3「读数」。 */
  labelledBy?: string;
}

type ChartKind = 'line' | 'bar' | 'stat';

function readChartConfig(definition: unknown): { chart: ChartKind; unit: string } {
  const root =
    typeof definition === 'object' && definition !== null && !Array.isArray(definition)
      ? (definition as Record<string, unknown>)
      : {};
  const display =
    typeof root.display === 'object' && root.display !== null && !Array.isArray(root.display)
      ? (root.display as Record<string, unknown>)
      : {};
  const chart =
    display.chart === 'line' || display.chart === 'bar' || display.chart === 'stat'
      ? display.chart
      : 'line';
  const unit = typeof display.unit === 'string' ? display.unit : '';
  return { chart, unit };
}

function ReadingsHeader({
  updatedAt,
  titleId,
  labelledBy,
}: {
  updatedAt: number | null;
  titleId: string;
  labelledBy?: string;
}): React.ReactElement {
  return (
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
      {labelledBy === undefined ? (
        <h3 id={titleId} className="text-sm font-medium text-text">
          读数
        </h3>
      ) : null}
      {updatedAt === null ? null : (
        <span className="text-hint text-dim">
          更新于 {formatRelative(new Date(updatedAt).toISOString())}
        </span>
      )}
    </div>
  );
}

function ReadingsSkeleton({ chart }: { chart: ChartKind }): React.ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="output-readings-skeleton"
      className="space-y-4"
    >
      {[0, 1].map((index) =>
        chart === 'stat' ? (
          <div key={index} className="space-y-1.5">
            <div className="sd-skeleton h-4 w-24" />
            <div className="sd-skeleton h-6 w-20" />
            <div className="sd-skeleton h-4 w-40" />
          </div>
        ) : (
          <div key={index} className="h-[150px] min-[720px]:h-[180px]">
            <ChartLoadingPlaceholder />
          </div>
        ),
      )}
    </div>
  );
}

function ReadingsEmpty({ coverageNote }: { coverageNote: string | null }): React.ReactElement {
  return (
    <div data-testid="output-readings-empty">
      <p className="text-meta text-muted">该时间窗口内没有数据</p>
      {coverageNote ? <p className="mt-1 text-hint text-dim">{coverageNote}</p> : null}
    </div>
  );
}

interface MetricsBodyProps {
  chart: ChartKind;
  unit: string;
  windowLabel: string;
  granularityMs: number;
  coverageNote: string | null;
  metrics: ReadingsMetricView[];
}

function MetricsBody(props: MetricsBodyProps): React.ReactElement {
  const { chart, unit, windowLabel, granularityMs, coverageNote, metrics } = props;
  const blocks = metrics.map((view, index) => (
    <OutputReadingsChart
      key={view.key}
      view={view}
      index={index}
      chart={chart}
      windowLabel={windowLabel}
      unit={unit}
      granularityMs={granularityMs}
      coverageNote={coverageNote}
    />
  ));
  if (chart === 'stat') return <div className="space-y-4">{blocks}</div>;
  return (
    <Tabs defaultValue="chart">
      <TabsList aria-label="读数视图" data-testid="output-readings-tabs">
        <TabsTrigger value="chart">图表</TabsTrigger>
        <TabsTrigger value="table">数据表</TabsTrigger>
      </TabsList>
      <TabsContent value="chart">
        <div className="space-y-4">{blocks}</div>
      </TabsContent>
      <TabsContent value="table">
        <OutputReadingsTable
          metrics={metrics}
          windowLabel={windowLabel}
          unit={unit}
          granularityMs={granularityMs}
          coverageNote={coverageNote}
        />
      </TabsContent>
    </Tabs>
  );
}

function ReadingsData({
  data,
  chart,
  unit,
}: {
  data: OutputReadings;
  chart: ChartKind;
  unit: string;
}): React.ReactElement {
  const windowLabel = rangeLabel(data.range);
  if (data.empty) return <ReadingsEmpty coverageNote={data.coverageNote} />;
  const metrics = buildMetricViews(data.metrics, false);
  return (
    <MetricsBody
      chart={chart}
      unit={unit}
      windowLabel={windowLabel}
      granularityMs={data.granularityMs}
      coverageNote={data.coverageNote}
      metrics={metrics}
    />
  );
}

export function OutputReadings({
  outputId,
  enabled,
  definition,
  labelledBy,
}: OutputReadingsProps): React.ReactElement {
  const titleId = React.useId();
  const { chart, unit } = readChartConfig(definition);
  const readings = useOutputReadings(outputId, enabled);
  let body: React.ReactElement;
  if (!enabled) {
    body = (
      <p className="text-meta text-muted" data-testid="output-readings-disabled">
        停用中 · 启用后展示读数
      </p>
    );
  } else if (readings.isLoading) {
    body = <ReadingsSkeleton chart={chart} />;
  } else if (readings.isNotFound) {
    body = <p className="text-meta text-muted">产出不存在</p>;
  } else if (readings.isWrongType) {
    body = <p className="text-meta text-muted">该产出不是看板组件</p>;
  } else if (readings.isError || !readings.data) {
    body = (
      <InlineError
        message="读数读取失败"
        onRetry={() => readings.refetch()}
        testId="output-readings-error"
      />
    );
  } else {
    body = <ReadingsData data={readings.data} chart={chart} unit={unit} />;
  }
  return (
    <section aria-labelledby={labelledBy ?? titleId} data-testid="output-readings">
      <ReadingsHeader
        updatedAt={enabled && readings.data ? readings.data.generatedAt : null}
        titleId={titleId}
        labelledBy={labelledBy}
      />
      {body}
    </section>
  );
}
