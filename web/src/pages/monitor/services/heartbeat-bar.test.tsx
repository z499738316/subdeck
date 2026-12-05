import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { MonitorHeartbeat } from '../monitor-types';
import { MonitorHeartbeat as HeartbeatBar } from './monitor-heartbeat';

function heartbeat(
  status: 'up' | 'down',
  minutesAgo: number,
  overrides: Partial<MonitorHeartbeat> = {},
): MonitorHeartbeat {
  return {
    status,
    checkedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    responseMs: status === 'up' ? 212 : null,
    attempts: status === 'up' ? 1 : 3,
    errorType: status === 'down' ? 'timeout' : '',
    httpStatus: status === 'up' ? 200 : 0,
    ...overrides,
  };
}

describe('MonitorHeartbeat', () => {
  it('50 格：不足左侧留空，左旧右新，aria-label 含正常/离线数', () => {
    const heartbeats = [heartbeat('up', 3), heartbeat('up', 2), heartbeat('down', 1)];
    const { container } = render(<HeartbeatBar heartbeats={heartbeats} />);
    const cells = container.querySelectorAll('[data-heartbeat-cell]');
    expect(cells).toHaveLength(50);
    expect(cells[46]).toHaveAttribute('data-state', 'empty');
    expect(cells[47]).toHaveAttribute('data-state', 'up');
    expect(cells[48]).toHaveAttribute('data-state', 'up');
    expect(cells[49]).toHaveAttribute('data-state', 'down');
    expect(screen.getByRole('img', { name: /正常 2，离线 1/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /连接超时/ })).toBeInTheDocument();
  });

  it('无心跳显示暂无心跳且不渲染格子', () => {
    const { container } = render(<HeartbeatBar heartbeats={[]} />);
    expect(screen.getByRole('img', { name: '暂无心跳' })).toHaveTextContent('暂无心跳');
    expect(container.querySelectorAll('[data-heartbeat-cell]')).toHaveLength(0);
  });

  it('详情尺寸使用 32 高的大心跳类', () => {
    render(<HeartbeatBar heartbeats={[heartbeat('up', 1)]} size="lg" />);
    expect(screen.getByTestId('monitor-heartbeat').className).toContain('msv-heartbeat-lg');
  });
});
