import type { MonitorStatus, MonitorType } from '../monitor-types';
import { StatusChip } from '@/components/common/status-chip';
import { monitorStatusLabel, monitorStatusTone, monitorTypeLabel } from './services-model';

export function MonitorStatusChip({
  status,
  testId = 'monitor-status-chip',
}: {
  status: MonitorStatus;
  testId?: string;
}) {
  return (
    <StatusChip tone={monitorStatusTone(status)} testId={testId}>
      {monitorStatusLabel(status)}
    </StatusChip>
  );
}

export function MonitorTypeBadge({ type }: { type: MonitorType }) {
  return (
    <span
      data-testid="monitor-type-badge"
      className="inline-flex h-5 shrink-0 items-center rounded-[8px] border border-border bg-surface-sunken px-1.5 font-mono text-[11px] text-muted"
    >
      {monitorTypeLabel(type)}
    </span>
  );
}
