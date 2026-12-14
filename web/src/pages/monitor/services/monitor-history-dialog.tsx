import * as React from 'react';
import type { MetricsRange, MonitorItem } from '../monitor-types';
import { ChartPanel, type ChartSeries } from '@/components/common/chart-panel';
import {
  HistoryDisabled,
  HistoryEmpty,
  HistoryError,
  HistoryLoading,
} from '../history/history-states';
import { HISTORY_DEFAULT_RANGE } from '../history/history-range-model';
import { HistoryDialogFrame, type HistoryState } from '../history/history-dialog-frame';
import { useMetricsHistory } from '../history/use-metrics-history';
import { buildServiceHistory, type ServiceHistoryGroup } from './service-history-model';

/**
 * 服务长期历史对话框：可用率/响应时间/HTTP 状态码/证书剩余天数。
 * HTTP 组仅 HTTP 类型；证书组仅 HTTP 类型且有点；四态与主机对话框一致。
 */
export function MonitorHistoryDialog({
  open,
  monitor,
  onOpenChange,
}: {
  open: boolean;
  monitor: MonitorItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [range, setRange] = React.useState<MetricsRange>(HISTORY_DEFAULT_RANGE);
  const activeChipRef = React.useRef<HTMLButtonElement>(null);
  const query = useMetricsHistory({
    kind: 'monitor',
    id: monitor?.id ?? null,
    open,
    range,
  });

  React.useEffect(() => {
    if (!open) setRange(HISTORY_DEFAULT_RANGE);
  }, [open, monitor?.id]);

  const data = query.data;
  const built = React.useMemo(
    () => buildServiceHistory(data?.series, monitor?.type ?? 'http', range),
    [data?.series, monitor?.type, range],
  );
  const state = resolveState(query, data, built.hasAnyData);
  if (!monitor) return null;
  return (
    <HistoryDialogFrame
      open={open}
      onOpenChange={onOpenChange}
      testId="monitor-history-dialog"
      range={range}
      state={state}
      enabled={data?.enabled}
      lagSeconds={data?.latencyOffsetSeconds}
      title={`服务历史 · ${monitor.name}`}
      description={`${monitor.name} 的长期指标趋势`}
      activeChipRef={activeChipRef}
      onRangeChange={setRange}
    >
      <MonitorHistoryBody
        state={state}
        groups={built.groups}
        onRetry={() => void query.refetch()}
      />
    </HistoryDialogFrame>
  );
}

function MonitorHistoryBody({
  state,
  groups,
  onRetry,
}: {
  state: HistoryState;
  groups: ServiceHistoryGroup[];
  onRetry: () => void;
}) {
  if (state === 'loading') return <HistoryLoading />;
  if (state === 'error') return <HistoryError onRetry={onRetry} />;
  if (state === 'disabled') return <HistoryDisabled />;
  if (state === 'empty') return <HistoryEmpty kind="service" />;
  return (
    <div data-testid="history-grid" className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-2">
      {groups.map((group) => (
        <ServiceHistoryPanel key={group.key} group={group} />
      ))}
    </div>
  );
}

function resolveState(
  query: { isPending: boolean; isError: boolean; isFetching: boolean },
  data: { enabled: boolean } | undefined,
  hasAnyData: boolean,
): HistoryState {
  if (query.isPending || (query.isFetching && query.isError)) return 'loading';
  if (query.isError || !data) return 'error';
  if (!data.enabled) return 'disabled';
  return hasAnyData ? 'ready' : 'empty';
}

const SUMMARY_TONE: Record<'warn' | 'danger', string> = {
  warn: 'text-warn',
  danger: 'text-danger',
};

function ServiceHistoryPanel({ group }: { group: ServiceHistoryGroup }) {
  const series: ChartSeries[] = group.series.map((item) => ({
    key: item.key,
    label: item.label,
    tone: item.tone,
  }));
  return (
    <ChartPanel
      title={group.title}
      summary={
        group.hasData ? (
          <span
            data-testid={`history-summary-${group.key}`}
            className={group.summaryTone ? SUMMARY_TONE[group.summaryTone] : undefined}
          >
            {group.summary}
          </span>
        ) : undefined
      }
      data={group.rows}
      series={series}
      type="line"
      height={180}
      table={false}
      xKey="label"
      testId={`history-chart-${group.key}`}
      curve={group.curve}
      yDomain={group.yDomain}
      chartAriaLabel={group.hasData ? group.chartAriaLabel : undefined}
      empty="所选范围内暂无该指标数据。"
    />
  );
}
