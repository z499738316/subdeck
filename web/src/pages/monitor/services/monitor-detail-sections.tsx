import type { MonitorChartPoint, MonitorItem, MonitorLastNotification } from '../monitor-types';
import { Bell, ChartLine, Eye, EyeOff, Pause, Pencil, Play, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { MonitorHeartbeat } from './monitor-heartbeat';
import { MonitorHeartbeatTable } from './monitor-heartbeat-table';
import { MonitorResponseChart } from './monitor-response-chart';
import { MonitorHistoryDialog } from './monitor-history-dialog';
import { MonitorStatusChip, MonitorTypeBadge } from './monitor-badges';
import type { MonitorTargetRevealState } from './monitor-detail-hooks';
import {
  heartbeatCountsText,
  intervalLabel,
  lastCheckedLabel,
  formatHeartbeatTime,
} from './services-model';

export function notificationText(notification?: MonitorLastNotification, loading = false): string {
  if (loading) return '最近通知：加载中…';
  if (!notification) return '最近通知：未发送';
  const time = notification.at ? ` · ${formatHeartbeatTime(notification.at)}` : '';
  const result = String(notification.result ?? '')
    .trim()
    .toLowerCase();
  const detail = (notification.detail ?? '').trim();
  const detailText = detail ? `（${detail}）` : '';
  if (result === 'success' || result === 'sent') return `最近通知：发送成功${time}`;
  if (result === 'failed') return `最近通知：发送失败${detailText}${time}`;
  if (result === 'skipped') return `最近通知：未发送${detailText}${time}`;
  return `最近通知：未发送${time}`;
}

function HistoryActionButton({
  monitor,
  onHistory,
}: {
  monitor: MonitorItem;
  onHistory: () => void;
}) {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onHistory}
      aria-label={`历史：${monitor.name}`}
      title="历史"
      data-testid="monitor-history"
    >
      <ChartLine aria-hidden className="size-4" />
      历史
    </Button>
  );
}

function MonitorDetailActions({
  monitor,
  paused,
  onHistory,
  onEdit,
  onTogglePause,
  onDelete,
}: {
  monitor: MonitorItem;
  paused: boolean;
  onHistory: () => void;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="msv-detail-actions">
      <HistoryActionButton monitor={monitor} onHistory={onHistory} />
      <Button
        variant="secondary"
        size="sm"
        onClick={onEdit}
        aria-label={`编辑监控：${monitor.name}`}
        data-testid="action-edit-detail"
      >
        <Pencil aria-hidden className="size-4" />
        编辑
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={onTogglePause}
        aria-label={`${paused ? '恢复监控' : '暂停监控'}：${monitor.name}`}
        data-testid="action-toggle-detail"
      >
        {paused ? (
          <Play aria-hidden className="size-4" />
        ) : (
          <Pause aria-hidden className="size-4" />
        )}
        {paused ? '恢复' : '暂停'}
      </Button>
      <Button
        variant="danger-outline"
        size="sm"
        onClick={onDelete}
        aria-label={`删除监控：${monitor.name}`}
        data-testid="action-delete-detail"
      >
        <Trash2 aria-hidden className="size-4" />
        删除
      </Button>
    </div>
  );
}

export function MonitorDetailHead({
  monitor,
  status,
  paused,
  onEdit,
  onTogglePause,
  onDelete,
  historyOpen,
  onHistoryOpenChange,
}: {
  monitor: MonitorItem;
  status: MonitorItem['status'];
  paused: boolean;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
}) {
  return (
    <div className="msv-detail-head">
      <MonitorStatusChip status={status} testId="monitor-detail-chip" />
      <h4 className="msv-detail-name" title={monitor.name}>
        {monitor.name}
      </h4>
      <MonitorTypeBadge type={monitor.type} />
      <span className="text-meta text-dim">{monitor.group || '未分组'}</span>
      <MonitorDetailActions
        monitor={monitor}
        paused={paused}
        onHistory={() => onHistoryOpenChange(true)}
        onEdit={onEdit}
        onTogglePause={onTogglePause}
        onDelete={onDelete}
      />
      <MonitorHistoryDialog
        open={historyOpen}
        monitor={monitor}
        onOpenChange={onHistoryOpenChange}
      />
    </div>
  );
}

export function MonitorDetailSub({
  monitor,
  now,
  target,
  targetLoading,
  onToggleTarget,
}: {
  monitor: MonitorItem;
  now: number;
  target: string | null;
  targetLoading: boolean;
  onToggleTarget: () => void;
}) {
  return (
    <div className="msv-detail-sub">
      <span className="font-mono" title={monitor.targetSummary}>
        {monitor.targetSummary}
      </span>
      <span aria-hidden>·</span>
      <span>{intervalLabel(monitor.intervalSeconds)}</span>
      <span aria-hidden>·</span>
      <span>最近检查 {lastCheckedLabel(monitor, now)}</span>
      <Button
        variant="ghost"
        size="sm"
        onClick={onToggleTarget}
        loading={targetLoading}
        aria-label={`${target ? '隐藏目标' : '查看目标'}：${monitor.name}`}
        data-testid={target ? 'action-hide-target' : 'action-view-target'}
      >
        {target ? (
          <EyeOff aria-hidden className="size-4" />
        ) : (
          <Eye aria-hidden className="size-4" />
        )}
        {target ? '隐藏' : '查看目标'}
      </Button>
      <span className="text-hint text-dim">读取完整目标会写审计</span>
    </div>
  );
}

export function MonitorDetailTargetState({
  target,
  targetError,
  downError,
  successAt,
  onRetry,
}: {
  target: string | null;
  targetError: string | null;
  downError: string;
  successAt: string | null;
  onRetry: () => void;
}) {
  return (
    <>
      {targetError ? (
        <p role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-meta text-danger">
          无法读取完整目标：{targetError}
          <Button variant="secondary" size="sm" onClick={onRetry}>
            重试
          </Button>
        </p>
      ) : null}
      {target ? (
        <div data-testid="monitor-target-reveal" data-private className="msv-target-well">
          {target}
        </div>
      ) : null}
      {downError ? (
        <p className="mt-2 text-meta text-danger">
          最近错误：{downError}
          {successAt ? ` · 最后成功 ${formatHeartbeatTime(successAt)}` : ''}
        </p>
      ) : null}
    </>
  );
}

export function MonitorDetailTargetSection({
  monitor,
  now,
  targetState,
  downError,
  successAt,
}: {
  monitor: MonitorItem;
  now: number;
  targetState: MonitorTargetRevealState;
  downError: string;
  successAt: string | null;
}) {
  return (
    <>
      <MonitorDetailSub
        monitor={monitor}
        now={now}
        target={targetState.target}
        targetLoading={targetState.targetLoading}
        onToggleTarget={() =>
          targetState.target ? targetState.setTarget(null) : void targetState.revealTarget()
        }
      />
      <MonitorDetailTargetState
        target={targetState.target}
        targetError={targetState.targetError}
        downError={downError}
        successAt={successAt}
        onRetry={() => void targetState.revealTarget()}
      />
    </>
  );
}

export function MonitorDetailHeartbeatSection({ live }: { live: MonitorItem }) {
  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <h4 className="text-[13px] font-semibold text-text">最近 50 次心跳</h4>
        <span className="text-meta text-muted">{heartbeatCountsText(live.heartbeats)}</span>
      </div>
      <div className="mt-2">
        <MonitorHeartbeat heartbeats={live.heartbeats} size="lg" />
      </div>
    </>
  );
}

export function MonitorDetailChartSection({
  live,
  now,
  isError,
  isPending,
  chartPoints,
  onRetry,
}: {
  live: MonitorItem;
  now: number;
  isError: boolean;
  isPending: boolean;
  chartPoints: MonitorChartPoint[];
  onRetry: () => void;
}) {
  return (
    <>
      {isError ? (
        <div className="mt-4">
          <ErrorState
            compact
            title="详情加载失败"
            message="响应曲线与最近通知暂不可用。"
            onRetry={onRetry}
          />
        </div>
      ) : null}

      <div className="msv-detail-grid">
        {isError ? null : (
          <MonitorResponseChart points={chartPoints} now={now} loading={isPending} />
        )}
        <MonitorHeartbeatTable heartbeats={live.heartbeats} retries={live.retries} />
      </div>
    </>
  );
}

export function MonitorDetailNotification({
  notification,
  loading,
}: {
  notification?: MonitorLastNotification;
  loading: boolean;
}) {
  const text = notificationText(notification, loading);
  return (
    <div
      className="mt-3 flex flex-wrap items-center gap-2 border-t border-border-soft pt-3 text-meta text-muted"
      data-testid="monitor-last-notification"
    >
      <Bell aria-hidden className="size-4 text-info" />
      <span
        role={loading ? 'status' : undefined}
        className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]"
        title={text}
      >
        {text}
      </span>
      <Link
        to="/settings?section=notify"
        className="ml-auto shrink-0 font-semibold text-accent underline-offset-4 hover:underline"
      >
        通知设置
      </Link>
    </div>
  );
}
