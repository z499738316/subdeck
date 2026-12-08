import { ChevronDown, MoreHorizontal, Pause, Pencil, Play, Trash2 } from 'lucide-react';
import type { MonitorItem } from '../monitor-types';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { MonitorTypeBadge, MonitorStatusChip } from './monitor-badges';
import { MonitorHeartbeat } from './monitor-heartbeat';
import {
  AVAILABILITY_TITLE,
  certificateState,
  formatAvailability,
  intervalLabel,
  lastCheckedLabel,
  monitorErrorLabel,
  rowResponseText,
} from './services-model';

const CERT_TONE: Record<'default' | 'warn' | 'danger', string> = {
  default: 'text-text',
  warn: 'text-warn',
  danger: 'text-danger',
};

export interface MonitorRowProps {
  monitor: MonitorItem;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
  registerExpandButton?: (element: HTMLButtonElement | null) => void;
}

function formatWindowEnd(value: string): string {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(at));
}

function RowThirdLine({ monitor, errorLabel }: { monitor: MonitorItem; errorLabel: string }) {
  const maintenance = monitor.maintenance;
  const showMaintenance =
    Boolean(maintenance) && monitor.status !== 'paused' && monitor.status !== 'unsupported';
  if (showMaintenance && errorLabel) {
    return (
      <>
        <span className="text-warn">维护中</span>
        <span aria-hidden> · </span>
        <span className="text-danger">{errorLabel}</span>
      </>
    );
  }
  if (showMaintenance && maintenance) {
    return <span className="text-warn">维护中 · 至 {formatWindowEnd(maintenance.endsAt)}</span>;
  }
  if (errorLabel) return <span className="text-danger">{errorLabel}</span>;
  if (monitor.assertionCount > 0)
    return <span className="text-dim">断言 {monitor.assertionCount} 项</span>;
  return null;
}

function rowThirdLineTitle(monitor: MonitorItem, errorLabel: string): string | undefined {
  if (monitor.maintenance && monitor.status !== 'paused' && monitor.status !== 'unsupported') {
    return `维护中：${monitor.maintenance.title} · 结束 ${formatDateTime(monitor.maintenance.endsAt)}`;
  }
  if (errorLabel) return errorLabel;
  if (monitor.assertionCount > 0) return `响应断言 ${monitor.assertionCount} 项`;
  return undefined;
}

function RowIdentity({
  monitor,
  lastChecked,
  errorLabel,
}: {
  monitor: MonitorItem;
  lastChecked: string;
  errorLabel: string;
}) {
  const lastCheckedTitle = monitor.lastCheckedAt
    ? formatDateTime(monitor.lastCheckedAt)
    : undefined;
  return (
    <div className="msv-cell-identity">
      <div className="msv-identity-name-line">
        <h3 className="msv-identity-name" title={monitor.name}>
          {monitor.name}
        </h3>
        <MonitorTypeBadge type={monitor.type} />
        <span className="msv-identity-group" title={monitor.group || '未分组'}>
          {monitor.group || '未分组'}
        </span>
      </div>
      <div className="msv-identity-meta">
        <span className="msv-identity-target" title={monitor.targetSummary}>
          {monitor.targetSummary}
        </span>
        <span className="msv-identity-rest">
          · {intervalLabel(monitor.intervalSeconds)} ·{' '}
          <span title={lastCheckedTitle}>{lastChecked}</span>
        </span>
      </div>
      <div className="msv-identity-error" title={rowThirdLineTitle(monitor, errorLabel)}>
        <RowThirdLine monitor={monitor} errorLabel={errorLabel} />
      </div>
    </div>
  );
}

function RowMetric({
  label,
  value,
  title,
  tone,
}: {
  label: string;
  value: string;
  title?: string;
  tone?: string;
}) {
  return (
    <div className="msv-metric">
      <div className="msv-metric-label">{label}</div>
      <div className={cn('msv-metric-value', tone)} title={title}>
        {value}
      </div>
    </div>
  );
}

function RowMetrics({
  monitor,
  cert,
}: {
  monitor: MonitorItem;
  cert: ReturnType<typeof certificateState>;
}) {
  const responseTone =
    monitor.status === 'down' || monitor.status === 'pending' ? 'text-dim' : undefined;
  return (
    <div className="msv-cell-metrics">
      <RowMetric
        label="24h 可用率"
        value={formatAvailability(monitor.availability24h)}
        title={AVAILABILITY_TITLE}
      />
      <RowMetric
        label="30d 可用率"
        value={formatAvailability(monitor.availability30d)}
        title={AVAILABILITY_TITLE}
      />
      <RowMetric label="响应" value={rowResponseText(monitor)} tone={responseTone} />
      <RowMetric label="证书" value={cert.text} tone={CERT_TONE[cert.tone]} />
    </div>
  );
}

function RowExpandButton({
  monitor,
  expanded,
  onToggle,
  registerExpandButton,
}: {
  monitor: MonitorItem;
  expanded: boolean;
  onToggle: () => void;
  registerExpandButton?: (element: HTMLButtonElement | null) => void;
}) {
  return (
    <Button
      ref={registerExpandButton}
      variant="ghost"
      size="icon-sm"
      aria-label={expanded ? `收起详情：${monitor.name}` : `展开详情：${monitor.name}`}
      aria-expanded={expanded}
      aria-controls={expanded ? `monitor-detail-${monitor.id}` : undefined}
      onClick={onToggle}
      data-testid={`monitor-expand-${monitor.id}`}
    >
      <ChevronDown
        aria-hidden
        className={cn('size-4 transition-transform', expanded && 'rotate-180')}
      />
    </Button>
  );
}

function RowMenu({
  monitor,
  paused,
  onEdit,
  onTogglePause,
  onDelete,
}: {
  monitor: MonitorItem;
  paused: boolean;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`监控操作：${monitor.name}`}
          data-testid={`monitor-menu-${monitor.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onEdit}>
          <Pencil aria-hidden className="size-4" />
          编辑
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onTogglePause}>
          {paused ? (
            <Play aria-hidden className="size-4" />
          ) : (
            <Pause aria-hidden className="size-4" />
          )}
          {paused ? '恢复' : '暂停'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={onDelete}>
          <Trash2 aria-hidden className="size-4" />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 固定行高 88/96/128/256 的监控行（02-ui §6.5）；展开区是行的兄弟块。 */
export function MonitorRow({
  monitor,
  now,
  expanded,
  onToggle,
  onEdit,
  onTogglePause,
  onDelete,
  registerExpandButton,
}: MonitorRowProps) {
  const errorLabel = monitor.status === 'down' ? monitorErrorLabel(monitor.lastErrorType) : '';
  const cert = certificateState(monitor.certExpiresAt, now);
  const lastChecked = lastCheckedLabel(monitor, now);

  return (
    <div
      data-testid={`monitor-row-${monitor.id}`}
      data-status={monitor.status}
      data-monitor-id={monitor.id}
      className="msv-row"
    >
      <div className="msv-cell-status">
        <MonitorStatusChip status={monitor.status} testId={`monitor-status-${monitor.id}`} />
      </div>

      <RowIdentity monitor={monitor} lastChecked={lastChecked} errorLabel={errorLabel} />

      <div className="msv-cell-heartbeat">
        <MonitorHeartbeat heartbeats={monitor.heartbeats} />
      </div>

      <RowMetrics monitor={monitor} cert={cert} />

      <div className="msv-cell-actions">
        <RowExpandButton
          monitor={monitor}
          expanded={expanded}
          onToggle={onToggle}
          registerExpandButton={registerExpandButton}
        />
        <RowMenu
          monitor={monitor}
          paused={monitor.status === 'paused'}
          onEdit={onEdit}
          onTogglePause={onTogglePause}
          onDelete={onDelete}
        />
      </div>
    </div>
  );
}
