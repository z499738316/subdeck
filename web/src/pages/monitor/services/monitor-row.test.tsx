import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MonitorItem } from '../monitor-types';
import { MonitorRow } from './monitor-row';

const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime();

function makeMonitor(overrides: Partial<MonitorItem> = {}): MonitorItem {
  return {
    id: 7,
    name: 'NAS 面板',
    group: '家庭',
    type: 'http',
    status: 'down',
    targetSummary: 'https://nas.example.com:5001',
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 2,
    notifyEnabled: true,
    enabled: true,
    lastCheckedAt: new Date(NOW - 60_000).toISOString(),
    lastResponseMs: 212,
    lastErrorType: 'timeout',
    lastFailureReason: '',
    assertionCount: 0,
    assertions: null,
    maintenance: null,
    lastHttpStatus: 0,
    certExpiresAt: new Date(NOW + 29 * 86_400_000 + 60_000).toISOString(),
    availability24h: 99.42,
    availability30d: 99.87,
    heartbeats: [
      {
        status: 'up',
        checkedAt: new Date(NOW - 120_000).toISOString(),
        responseMs: 212,
        attempts: 1,
        errorType: '',
        httpStatus: 200,
      },
      {
        status: 'down',
        checkedAt: new Date(NOW - 60_000).toISOString(),
        responseMs: null,
        attempts: 3,
        errorType: 'timeout',
        httpStatus: 0,
      },
    ],
    ...overrides,
  };
}

function renderRow(overrides: Partial<Parameters<typeof MonitorRow>[0]> = {}) {
  const props = {
    monitor: makeMonitor(),
    now: NOW,
    expanded: false,
    onToggle: vi.fn(),
    onEdit: vi.fn(),
    onTogglePause: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
  const view = render(<MonitorRow {...props} />);
  return { ...view, props };
}

describe('MonitorRow', () => {
  it('固定行高类、离线状态文字、错误类型与响应 —', () => {
    const { container } = renderRow();
    const row = screen.getByTestId('monitor-row-7');
    expect(row.className).toContain('msv-row');
    expect(row).toHaveAttribute('data-status', 'down');
    expect(row).toHaveTextContent('离线');
    expect(row).toHaveTextContent('连接超时');
    expect(row).toHaveTextContent('每 60 秒');
    expect(row).toHaveTextContent('1 分钟前');
    expect(screen.getByText('—', { selector: '.msv-metric-value' })).toBeInTheDocument();
    expect(within(row).getByText('剩余 29 天')).toHaveClass('text-warn');
    expect(container.querySelectorAll('[data-heartbeat-cell]')).toHaveLength(50);
  });

  it('目标摘要 title 只放摘要本身，类型徽标与分组可见', () => {
    renderRow();
    const target = screen.getByText('https://nas.example.com:5001');
    expect(target).toHaveAttribute('title', 'https://nas.example.com:5001');
    expect(screen.getByTestId('monitor-type-badge')).toHaveTextContent('HTTP');
    expect(screen.getByText('家庭')).toBeInTheDocument();
  });

  it('展开按钮带 aria-expanded/aria-controls 与对象名', async () => {
    const user = userEvent.setup();
    const { props } = renderRow({ expanded: true });
    const button = screen.getByRole('button', { name: '收起详情：NAS 面板' });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('aria-controls', 'monitor-detail-7');
    await user.click(button);
    expect(props.onToggle).toHaveBeenCalledTimes(1);
  });

  it('无心跳显示暂无心跳且不渲染格子', () => {
    const { container } = renderRow({ monitor: makeMonitor({ heartbeats: [] }) });
    expect(screen.getByText('暂无心跳')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-heartbeat-cell]')).toHaveLength(0);
  });

  it('暂停行显示暂停，响应保留最近值', () => {
    renderRow({ monitor: makeMonitor({ status: 'paused', heartbeats: [] }) });
    expect(screen.getByText('暂停')).toBeInTheDocument();
    expect(screen.getByText('212 ms')).toBeInTheDocument();
    expect(screen.getByText('暂停期间不探测')).toBeInTheDocument();
  });
});
