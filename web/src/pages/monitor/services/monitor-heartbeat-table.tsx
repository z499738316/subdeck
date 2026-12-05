import type { MonitorHeartbeat } from '../monitor-types';
import { useMediaQuery } from '@/hooks/use-ui';
import { formatHeartbeatTime, monitorErrorLabelOrDash, orderedHeartbeats } from './services-model';

function statusText(status: MonitorHeartbeat['status']): string {
  return status === 'up' ? '正常' : '离线';
}

function statusColor(status: MonitorHeartbeat['status']): string {
  return status === 'up' ? 'var(--color-success)' : 'var(--color-danger)';
}

function responseText(heartbeat: MonitorHeartbeat): string {
  if (heartbeat.status !== 'up' || heartbeat.responseMs === null) return '—';
  return `${Math.round(heartbeat.responseMs)} ms`;
}

function attemptText(heartbeat: MonitorHeartbeat, retries: number): string {
  return `${heartbeat.attempts} / ${Math.max(1, retries + 1)}`;
}

function httpText(heartbeat: MonitorHeartbeat): string {
  return heartbeat.httpStatus ? String(heartbeat.httpStatus) : '—';
}

function HeartbeatState({ status }: { status: MonitorHeartbeat['status'] }) {
  return (
    <span className="msv-hb-state">
      <span aria-hidden className="msv-hb-dot" style={{ background: statusColor(status) }} />
      {statusText(status)}
    </span>
  );
}

function HeartbeatDesktopTable({
  ordered,
  retries,
}: {
  ordered: MonitorHeartbeat[];
  retries: number;
}) {
  return (
    <table className="msv-hb-table" data-testid="monitor-heartbeat-table">
      <caption className="sr-only">
        最近心跳，包含时间、状态、响应、尝试、错误与 HTTP 状态码
      </caption>
      <thead>
        <tr>
          <th scope="col">时间</th>
          <th scope="col">状态</th>
          <th scope="col">响应</th>
          <th scope="col">尝试</th>
          <th scope="col">错误</th>
          <th scope="col">HTTP</th>
        </tr>
      </thead>
      <tbody>
        {ordered.map((heartbeat, index) => (
          <tr key={`${heartbeat.checkedAt}-${index}`}>
            <td>{formatHeartbeatTime(heartbeat.checkedAt, true)}</td>
            <td>
              <HeartbeatState status={heartbeat.status} />
            </td>
            <td>{responseText(heartbeat)}</td>
            <td>{attemptText(heartbeat, retries)}</td>
            <td>{monitorErrorLabelOrDash(heartbeat.errorType)}</td>
            <td>{httpText(heartbeat)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function HeartbeatCards({ ordered, retries }: { ordered: MonitorHeartbeat[]; retries: number }) {
  return (
    <div className="msv-hb-cards" data-testid="monitor-heartbeat-cards">
      {ordered.map((heartbeat, index) => (
        <div key={`${heartbeat.checkedAt}-${index}`} className="msv-hb-card">
          <div className="msv-hb-card-row">
            <span className="msv-hb-card-label">时间</span>
            <span className="msv-hb-card-value">
              {formatHeartbeatTime(heartbeat.checkedAt, true)}
            </span>
          </div>
          <div className="msv-hb-card-row">
            <span className="msv-hb-card-label">状态</span>
            <span className="msv-hb-card-value">
              <HeartbeatState status={heartbeat.status} />
            </span>
          </div>
          <div className="msv-hb-card-row">
            <span className="msv-hb-card-label">响应 / 尝试</span>
            <span className="msv-hb-card-value">
              {responseText(heartbeat)} · {attemptText(heartbeat, retries)}
            </span>
          </div>
          <div className="msv-hb-card-row">
            <span className="msv-hb-card-label">错误 / HTTP</span>
            <span className="msv-hb-card-value">
              {monitorErrorLabelOrDash(heartbeat.errorType)} · {httpText(heartbeat)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/** 最近心跳表：时间/状态/响应/尝试/错误/HTTP；<720 转键值卡（02-ui §6.10）。 */
export function MonitorHeartbeatTable({
  heartbeats,
  retries,
}: {
  heartbeats: MonitorHeartbeat[];
  retries: number;
}) {
  const isDesktop = useMediaQuery('(min-width: 720px)');
  const ordered = orderedHeartbeats(heartbeats).reverse();

  return (
    <section className="msv-detail-section" aria-label="最近心跳">
      <div className="msv-detail-section-head">
        <h4 className="msv-detail-section-title">最近心跳</h4>
        <span className="msv-detail-section-meta">最近 50 次</span>
      </div>
      {ordered.length === 0 ? (
        <p className="text-meta text-dim">暂无心跳</p>
      ) : (
        <div className="msv-hb-scroll">
          {isDesktop ? (
            <HeartbeatDesktopTable ordered={ordered} retries={retries} />
          ) : (
            <HeartbeatCards ordered={ordered} retries={retries} />
          )}
        </div>
      )}
    </section>
  );
}
