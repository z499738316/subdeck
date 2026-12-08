import type { MonitorItem } from '../monitor-types';
import type { B4MonitorDetailView } from '@/lib/contracts/generated';
import { MonitorDetailMetrics } from './monitor-detail-metrics';
import { MonitorAssertionSummary, MonitorMaintenanceNote } from './monitor-assertion-summary';
import { useMonitorTargetReveal } from './monitor-detail-hooks';
import {
  MonitorDetailChartSection,
  MonitorDetailHead,
  MonitorDetailHeartbeatSection,
  MonitorDetailNotification,
  MonitorDetailTargetSection,
} from './monitor-detail-sections';
import { lastSuccessAt, monitorErrorLabel } from './services-model';
import { useMonitorDetail } from './use-monitor-data';

export interface MonitorDetailProps {
  monitor: MonitorItem;
  now: number;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
  /** 历史对话框 open 状态由 tab 持有，与其它对话框统一参与 Esc 协调。 */
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
}

function MonitorDetailSections({
  live,
  detail,
  detailData,
  now,
}: {
  live: MonitorItem;
  detail: ReturnType<typeof useMonitorDetail>;
  detailData: B4MonitorDetailView | undefined;
  now: number;
}) {
  return (
    <>
      <MonitorMaintenanceNote monitor={live} />
      <MonitorDetailMetrics monitor={live} now={now} />
      <MonitorAssertionSummary monitor={live} />
      <MonitorDetailHeartbeatSection live={live} />
      <MonitorDetailChartSection
        live={live}
        now={now}
        isError={detail.isError}
        isPending={detail.isPending}
        chartPoints={detailData?.chart ?? []}
        onRetry={() => void detail.refetch()}
      />
      <MonitorDetailNotification
        notification={detailData?.lastNotification}
        loading={detail.isPending}
      />
    </>
  );
}

/** 行内详情展开区（02-ui §6.8）：紧贴 MonitorRow 下方，不改变行高。 */
export function MonitorDetail({
  monitor,
  now,
  onEdit,
  onTogglePause,
  onDelete,
  historyOpen,
  onHistoryOpenChange,
}: MonitorDetailProps) {
  const detail = useMonitorDetail(monitor.id);
  const detailData = detail.data?.data;
  const live = detailData ?? monitor;
  const targetState = useMonitorTargetReveal(monitor.id);
  const paused = live.status === 'paused';
  const downError = live.status === 'down' ? monitorErrorLabel(live.lastErrorType) : '';
  const successAt = lastSuccessAt(live);
  return (
    <div
      id={`monitor-detail-${monitor.id}`}
      role="region"
      aria-label={`监控详情：${monitor.name}`}
      data-testid={`monitor-detail-${monitor.id}`}
      className="msv-detail"
    >
      <MonitorDetailHead
        monitor={live}
        status={live.status}
        paused={paused}
        onEdit={onEdit}
        onTogglePause={onTogglePause}
        onDelete={onDelete}
        historyOpen={historyOpen}
        onHistoryOpenChange={onHistoryOpenChange}
      />
      <MonitorDetailTargetSection
        monitor={monitor}
        now={now}
        targetState={targetState}
        downError={downError}
        successAt={successAt}
      />
      <MonitorDetailSections live={live} detail={detail} detailData={detailData} now={now} />
    </div>
  );
}
