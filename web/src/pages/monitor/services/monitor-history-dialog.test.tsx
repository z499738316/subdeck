import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MonitorItem } from '../monitor-types';
import type { MetricsResponse } from '../monitor-types';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import { MonitorHistoryDialog } from './monitor-history-dialog';

function makeMonitor(overrides: Partial<MonitorItem> = {}): MonitorItem {
  return {
    id: 1,
    name: 'svc-http',
    group: 'G',
    type: 'http',
    status: 'up',
    targetSummary: 'https://example.test/',
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 0,
    notifyEnabled: true,
    enabled: true,
    lastCheckedAt: null,
    lastResponseMs: 20,
    lastErrorType: '',
    lastFailureReason: '',
    assertionCount: 0,
    assertions: null,
    maintenance: null,
    lastHttpStatus: 200,
    certExpiresAt: null,
    availability24h: 100,
    availability30d: 100,
    heartbeats: [],
    ...overrides,
  };
}

const READY: MetricsResponse = {
  enabled: true,
  range: '24h' as const,
  step: 300,
  latencyOffsetSeconds: 10,
  series: [
    {
      metric: 'subdeck_service_availability_percent',
      points: [
        [100, 100],
        [160, 0],
      ],
    },
    {
      metric: 'subdeck_service_latency_ms',
      points: [
        [100, 20],
        [160, 40],
      ],
    },
    {
      metric: 'subdeck_service_http_status',
      points: [
        [100, 200],
        [160, 500],
      ],
    },
    {
      metric: 'subdeck_service_cert_expires_timestamp_seconds',
      points: [[100, 100 + 20 * 86400]],
    },
  ],
};

function renderDialog(monitor = makeMonitor(), open = true) {
  const onOpenChange = vi.fn();
  renderWithProviders(
    <MonitorHistoryDialog open={open} monitor={monitor} onOpenChange={onOpenChange} />,
  );
  return { onOpenChange };
}

afterEach(() => vi.restoreAllMocks());

describe('服务历史对话框', () => {
  it('HTTP 成功态：4 组、状态码阶梯线、证书 warn 文案', async () => {
    vi.spyOn(api, 'monitorMetrics').mockResolvedValue({ data: READY });
    renderDialog();
    await screen.findByTestId('history-chart-availability');
    for (const key of ['availability', 'latency', 'http', 'cert']) {
      expect(screen.getByTestId(`history-chart-${key}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('history-summary-availability')).toHaveTextContent(
      '最近 0.0% · 最低 0.0%',
    );
    expect(screen.getByTestId('history-summary-http')).toHaveTextContent('非 2xx 1 个时段');
    const cert = screen.getByTestId('history-summary-cert');
    expect(cert).toHaveTextContent('30 天内到期');
    expect(cert.className).toContain('text-warn');
    expect(screen.getByTestId('history-lag-note')).toHaveTextContent('最新点可能延迟约 10 秒');
    expect(screen.getByTestId('history-lag-note')).toHaveAttribute('data-latency-seconds', '10');
  });

  it('非 HTTP：只有可用率与响应时间组', async () => {
    vi.spyOn(api, 'monitorMetrics').mockResolvedValue({ data: READY });
    renderDialog(makeMonitor({ type: 'tcp', name: 'svc-tcp' }));
    await screen.findByTestId('history-chart-availability');
    expect(screen.getByTestId('history-chart-latency')).toBeInTheDocument();
    expect(screen.queryByTestId('history-chart-http')).not.toBeInTheDocument();
    expect(screen.queryByTestId('history-chart-cert')).not.toBeInTheDocument();
  });

  it('未启用：隐藏范围组且无重试', async () => {
    vi.spyOn(api, 'monitorMetrics').mockResolvedValue({
      data: { ...READY, enabled: false, series: [] },
    });
    renderDialog();
    await screen.findByTestId('history-disabled');
    expect(screen.queryByTestId('history-range')).not.toBeInTheDocument();
    expect(screen.queryByTestId('history-retry')).not.toBeInTheDocument();
  });

  it('空态使用服务侧文案', async () => {
    vi.spyOn(api, 'monitorMetrics').mockResolvedValue({ data: { ...READY, series: [] } });
    renderDialog();
    const empty = await screen.findByTestId('history-empty');
    expect(empty).toHaveTextContent('等待下一次探测');
    expect(screen.getByTestId('monitor-history-dialog')).toHaveAttribute('data-state', 'empty');
  });

  it('错误态固定文案 + 重试', async () => {
    vi.spyOn(api, 'monitorMetrics').mockRejectedValue(
      new ApiError({ message: 'boom', status: 503 }),
    );
    renderDialog();
    await screen.findByTestId('history-error');
    expect(screen.getByRole('alert')).toHaveTextContent('长期历史暂不可用');
    await userEvent.click(screen.getByTestId('history-retry'));
    await waitFor(() =>
      expect(vi.mocked(api.monitorMetrics).mock.calls.length).toBeGreaterThanOrEqual(2),
    );
  });
});

it('延迟提示消费服务端 60 秒（1m）', async () => {
  vi.spyOn(api, 'monitorMetrics').mockResolvedValue({
    data: { ...READY, latencyOffsetSeconds: 60 },
  });
  renderDialog();
  await screen.findByTestId('history-chart-availability');
  expect(screen.getByTestId('history-lag-note')).toHaveTextContent('最新点可能延迟约 60 秒');
  expect(screen.getByTestId('history-lag-note')).toHaveAttribute('data-latency-seconds', '60');
});
