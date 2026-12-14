import type { MonitorItem } from '../monitor-types';
import { cn } from '@/lib/utils';
import { MonitorStatusChip } from './monitor-badges';
import {
  AVAILABILITY_TITLE,
  certificateState,
  formatAvailability,
  formatResponseMs,
  lastCheckedLabel,
} from './services-model';

const CERT_TONE = {
  default: 'text-text',
  warn: 'text-warn',
  danger: 'text-danger',
} as const;

interface MetricCell {
  key: string;
  label: string;
  value: string;
  tone?: 'default' | 'warn' | 'danger' | 'dim';
  title?: string;
}

/** 详情指标条 6 格：当前状态 / 最近检查 / 最近响应 / 24h / 30d / 证书。 */
export function MonitorDetailMetrics({ monitor, now }: { monitor: MonitorItem; now: number }) {
  const cert = certificateState(monitor.certExpiresAt, now);
  const cells: MetricCell[] = [
    { key: 'checked', label: '最近检查', value: lastCheckedLabel(monitor, now) },
    {
      key: 'response',
      label: '最近响应',
      value: monitor.status === 'down' ? '—' : formatResponseMs(monitor.lastResponseMs),
      tone: monitor.status === 'down' ? 'dim' : 'default',
    },
    {
      key: 'availability24h',
      label: '24h 可用率',
      value: formatAvailability(monitor.availability24h),
      title: AVAILABILITY_TITLE,
    },
    {
      key: 'availability30d',
      label: '30d 可用率',
      value: formatAvailability(monitor.availability30d),
      title: AVAILABILITY_TITLE,
    },
    { key: 'cert', label: '证书', value: cert.text, tone: cert.tone },
  ];

  return (
    <dl className="msv-detail-metrics" aria-label="监控指标">
      <div className="msv-detail-metric" data-testid="monitor-detail-status">
        <dt className="msv-detail-metric-label">当前状态</dt>
        <dd className="mt-1.5">
          <MonitorStatusChip status={monitor.status} testId="monitor-detail-status-chip" />
        </dd>
      </div>
      {cells.map((cell) => (
        <div
          key={cell.key}
          className="msv-detail-metric"
          data-testid={`monitor-detail-${cell.key}`}
        >
          <dt className="msv-detail-metric-label">{cell.label}</dt>
          <dd
            className={cn(
              'msv-detail-metric-value',
              cell.tone === 'dim' && 'text-dim',
              cell.tone === 'warn' && 'text-warn',
              cell.tone === 'danger' && 'text-danger',
              !cell.tone && 'text-text',
              cell.tone === 'default' && CERT_TONE.default,
            )}
            title={cell.title}
          >
            {cell.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
