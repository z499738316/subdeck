import { afterEach, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MetricsResponse, MetricsSeries } from '../monitor-types';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import { makeHost } from './hosts-test-fixtures';
import { HostHistoryDialog } from './host-history-dialog';

const CPU_SERIES: MetricsSeries = {
  metric: 'subdeck_host_cpu_percent',
  points: [
    [100, 12.3],
    [160, 13.1],
  ],
};

const READY: MetricsResponse = {
  enabled: true,
  range: '24h' as const,
  step: 300,
  latencyOffsetSeconds: 10,
  series: [CPU_SERIES],
};

function renderDialog({ open = true } = {}) {
  const onOpenChange = vi.fn();
  renderWithProviders(
    <HostHistoryDialog open={open} host={makeHost()} onOpenChange={onOpenChange} />,
  );
  return { onOpenChange };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it('成功态：7 组、默认 24h、延迟提示 10 秒、图表文本替代与摘要', async () => {
  vi.spyOn(api, 'hostMetrics').mockResolvedValue({ data: READY });
  renderDialog();
  await screen.findByTestId('history-chart-cpu');
  const dialog = screen.getByTestId('host-history-dialog');
  expect(dialog).toHaveAttribute('data-state', 'ready');
  expect(dialog).toHaveAttribute('data-range', '24h');
  expect(dialog).toHaveAttribute('data-enabled', 'true');
  for (const key of ['cpu', 'load', 'memory', 'disk', 'network', 'latency', 'loss']) {
    expect(screen.getByTestId(`history-chart-${key}`)).toBeInTheDocument();
  }
  expect(screen.getByTestId('history-range-24h')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByTestId('history-lag-note')).toHaveTextContent('最新点可能延迟约 10 秒');
  expect(screen.getByTestId('history-lag-note')).toHaveAttribute('data-latency-seconds', '10');
  expect(screen.getByTestId('history-summary-cpu')).toHaveTextContent(
    '最近 13.1% · 最低 12.3% · 最高 13.1%',
  );
  const image = await screen.findByRole('img');
  expect(image).toHaveAttribute(
    'aria-label',
    expect.stringContaining('CPU 使用率（%）折线图，24 小时'),
  );
  expect(screen.getByTestId('history-chart-latency')).toHaveTextContent('暂无数据');
  expect(screen.queryByTestId('history-loading')).not.toBeInTheDocument();
});

it('切换范围：相同范围不重复请求，新范围重新查询', async () => {
  const spy = vi.spyOn(api, 'hostMetrics').mockResolvedValue({ data: READY });
  renderDialog();
  await screen.findByTestId('history-chart-cpu');
  const before = spy.mock.calls.length;
  await userEvent.click(screen.getByTestId('history-range-24h'));
  expect(spy.mock.calls.length).toBe(before);
  await userEvent.click(screen.getByTestId('history-range-7d'));
  await waitFor(() => expect(spy).toHaveBeenCalledWith(1, '7d'));
  await waitFor(() =>
    expect(screen.getByTestId('host-history-dialog')).toHaveAttribute('data-range', '7d'),
  );
});

it('加载态：role=status/aria-busy，工具栏可用，无延迟提示', () => {
  vi.spyOn(api, 'hostMetrics').mockReturnValue(new Promise(() => {}));
  renderDialog();
  const loading = screen.getByTestId('history-loading');
  expect(loading).toHaveAttribute('role', 'status');
  expect(loading).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByTestId('history-range')).toBeInTheDocument();
  expect(screen.queryByTestId('history-lag-note')).not.toBeInTheDocument();
});

it('空态：暂无历史数据 + 等待下一次上报说明', async () => {
  vi.spyOn(api, 'hostMetrics').mockResolvedValue({ data: { ...READY, series: [] } });
  renderDialog();
  const empty = await screen.findByTestId('history-empty');
  expect(empty).toHaveTextContent('暂无历史数据');
  expect(empty).toHaveTextContent('等待下一次上报');
  expect(screen.getByTestId('host-history-dialog')).toHaveAttribute('data-state', 'empty');
  expect(screen.getByTestId('history-lag-note')).toBeInTheDocument();
});

it('未启用：隐藏范围组、无重试、无延迟提示', async () => {
  vi.spyOn(api, 'hostMetrics').mockResolvedValue({
    data: { ...READY, enabled: false, series: [] },
  });
  renderDialog();
  const disabled = await screen.findByTestId('history-disabled');
  expect(disabled).toHaveTextContent('长期历史未启用');
  expect(disabled).toHaveTextContent('启用 VictoriaMetrics 后可查看长期趋势。');
  expect(screen.queryByTestId('history-range')).not.toBeInTheDocument();
  expect(screen.queryByTestId('history-retry')).not.toBeInTheDocument();
  expect(screen.queryByTestId('history-lag-note')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-history-dialog')).toHaveAttribute('data-state', 'disabled');
});

it('错误态：固定文案 + 重试；不显示原始 message', async () => {
  const spy = vi
    .spyOn(api, 'hostMetrics')
    .mockRejectedValue(new ApiError({ message: 'vm_unavailable 127.0.0.1:8428', status: 503 }));
  renderDialog();
  const error = await screen.findByTestId('history-error');
  const alert = screen.getByRole('alert');
  expect(error).toContainElement(alert);
  expect(alert).toHaveTextContent('长期历史暂不可用');
  expect(error).not.toHaveTextContent('127.0.0.1');
  expect(screen.getByTestId('history-retry')).toBeInTheDocument();
  await userEvent.click(screen.getByTestId('history-retry'));
  await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2));
});

it('延迟提示：按响应 30/60 显示，字段缺失/非法值回退 10', async () => {
  const legacy: MetricsResponse = { ...READY };
  delete (legacy as Partial<MetricsResponse>).latencyOffsetSeconds;
  for (const [value, expected] of [
    [30, '30'],
    [60, '60'],
    [undefined, '10'],
    [0, '10'],
    [1.5, '10'],
  ] as const) {
    vi.spyOn(api, 'hostMetrics').mockResolvedValue({
      data: value === undefined ? legacy : { ...READY, latencyOffsetSeconds: value },
    });
    const { unmount } = renderWithProviders(
      <HostHistoryDialog open host={makeHost()} onOpenChange={vi.fn()} />,
    );
    await screen.findByTestId('history-chart-cpu');
    const note = screen.getByTestId('history-lag-note');
    expect(note).toHaveTextContent(`最新点可能延迟约 ${expected} 秒`);
    expect(note).toHaveAttribute('data-latency-seconds', expected);
    unmount();
    vi.restoreAllMocks();
  }
});

it('打开后初始焦点在默认范围 chip', async () => {
  vi.spyOn(api, 'hostMetrics').mockResolvedValue({ data: READY });
  renderDialog();
  await waitFor(() => expect(screen.getByTestId('history-range-24h')).toHaveFocus());
});
