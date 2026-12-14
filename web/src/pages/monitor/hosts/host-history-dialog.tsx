import * as React from 'react';
import type { HostItem, MetricsRange } from '../monitor-types';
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
import { buildHostHistory, type HistoryChartGroup } from './host-history-model';

/**
 * 主机长期历史对话框：7 组图表、1h/24h/7d/30d、四态与按服务端生效值显示的延迟提示。
 * 只读、无路由；关闭后焦点由 Radix 返回触发按钮。
 */
export function HostHistoryDialog({
  open,
  host,
  onOpenChange,
}: {
  open: boolean;
  host: HostItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [range, setRange] = React.useState<MetricsRange>(HISTORY_DEFAULT_RANGE);
  const activeChipRef = React.useRef<HTMLButtonElement>(null);
  const query = useMetricsHistory({ kind: 'host', id: host?.id ?? null, open, range });

  React.useEffect(() => {
    if (!open) setRange(HISTORY_DEFAULT_RANGE);
  }, [open, host?.id]);

  const data = query.data;
  const built = React.useMemo(() => buildHostHistory(data?.series, range), [data?.series, range]);
  const state = resolveState(query, data, built.hasAnyData);
  if (!host) return null;
  return (
    <HistoryDialogFrame
      open={open}
      onOpenChange={onOpenChange}
      testId="host-history-dialog"
      range={range}
      state={state}
      enabled={data?.enabled}
      lagSeconds={data?.latencyOffsetSeconds}
      title={`主机历史 · ${host.name}`}
      description={`${host.name} 的长期指标趋势`}
      activeChipRef={activeChipRef}
      onRangeChange={setRange}
    >
      <HostHistoryBody state={state} groups={built.groups} onRetry={() => void query.refetch()} />
    </HistoryDialogFrame>
  );
}

function HostHistoryBody({
  state,
  groups,
  onRetry,
}: {
  state: HistoryState;
  groups: HistoryChartGroup[];
  onRetry: () => void;
}) {
  if (state === 'loading') return <HistoryLoading />;
  if (state === 'error') return <HistoryError onRetry={onRetry} />;
  if (state === 'disabled') return <HistoryDisabled />;
  if (state === 'empty') return <HistoryEmpty kind="host" />;
  return (
    <div data-testid="history-grid" className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-2">
      {groups.map((group) => (
        <HostHistoryPanel key={group.key} group={group} />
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

function HostHistoryPanel({ group }: { group: HistoryChartGroup }) {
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
          <span data-testid={`history-summary-${group.key}`}>{group.summary}</span>
        ) : undefined
      }
      data={group.rows}
      series={series}
      type="line"
      height={180}
      table={false}
      xKey="label"
      testId={`history-chart-${group.key}`}
      yDomain={group.yDomain}
      chartAriaLabel={group.hasData ? group.chartAriaLabel : undefined}
      empty="所选范围内暂无该指标数据。"
      className={group.key === 'network' ? 'min-[900px]:col-span-2' : undefined}
    />
  );
}
