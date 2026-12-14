import type { MonitorHeartbeat as Heartbeat } from '../monitor-types';
import { cn } from '@/lib/utils';
import { heartbeatAriaLabel, heartbeatTitle, orderedHeartbeats } from './services-model';

export interface MonitorHeartbeatProps {
  heartbeats: Heartbeat[];
  size?: 'sm' | 'lg';
  className?: string;
}

/**
 * 最近 50 次心跳条：左旧右新、不足左侧留空、不插值；每格 aria-hidden，
 * 整条 role="img" + 文本替代（02-ui §6.6）。
 */
export function MonitorHeartbeat({ heartbeats, size = 'sm', className }: MonitorHeartbeatProps) {
  const ordered = orderedHeartbeats(heartbeats);
  const large = size === 'lg';
  if (ordered.length === 0) {
    return (
      <div
        data-testid="monitor-heartbeat"
        data-empty="true"
        role="img"
        aria-label="暂无心跳"
        className={cn('msv-heartbeat msv-heartbeat-empty', large && 'msv-heartbeat-lg', className)}
      >
        <span>暂无心跳</span>
      </div>
    );
  }

  const pad = Math.max(0, 50 - ordered.length);
  return (
    <div
      data-testid="monitor-heartbeat"
      role="img"
      aria-label={heartbeatAriaLabel(ordered)}
      className={cn('msv-heartbeat', large && 'msv-heartbeat-lg', className)}
    >
      {Array.from({ length: pad }).map((_, index) => (
        <span
          key={`pad-${index}`}
          data-heartbeat-cell
          data-state="empty"
          aria-hidden
          className="msv-heartbeat-cell"
        />
      ))}
      {ordered.map((heartbeat, index) => (
        <span
          key={`${heartbeat.checkedAt}-${index}`}
          data-heartbeat-cell
          data-state={heartbeat.status}
          title={heartbeatTitle(heartbeat)}
          aria-hidden
          className="msv-heartbeat-cell"
        />
      ))}
    </div>
  );
}
