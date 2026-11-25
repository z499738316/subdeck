import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { renderWithProviders } from '@/test/utils';
import { AvailabilityChartsFallback, AvailabilityDialog } from './availability-dialog';

vi.mock('@/lib/api', () => ({ api: { availability: vi.fn() } }));
vi.mock('./availability-charts', () => ({
  AvailabilityCharts: ({ data }: { data: { totals: { attempted: number } } }) => (
    <div data-testid="availability-chart">lazy-chart:{data.totals.attempted}</div>
  ),
}));

const RESOURCE = {
  id: 7,
  slug: 'demo-ai',
  name: 'AI 模型 A',
  kind: 'ai_model',
  ai: { model: 'demo-model' },
} as unknown as Resource;

function totals(attempted: number) {
  return {
    requests: attempted,
    ok: attempted,
    fail: 0,
    attempted,
    availability: attempted ? 1 : null,
    avgFirstByteMs: attempted ? 100 : 0,
    avgDurationMs: attempted ? 120 : 0,
    latencySamples: attempted,
    lastSeenAt: attempted ? '2026-11-24T23:59:00.000Z' : null,
  };
}

function payload(attempted: number) {
  return {
    resourceId: 7,
    resourceName: 'AI 模型 A',
    model: 'demo-model',
    range: '24h',
    since: '2026-11-24T00:00:00.000Z',
    labels: [],
    buckets: [],
    current: totals(attempted),
    totals: totals(attempted),
  };
}

function renderDialog() {
  return renderWithProviders(
    <AvailabilityDialog
      resource={RESOURCE}
      open
      onOpenChange={() => {}}
      range="24h"
      onRangeChange={() => {}}
    />,
  );
}

describe('AvailabilityDialog 懒加载', () => {
  it('按需加载图表 chunk，加载完成后渲染图表区域', async () => {
    vi.mocked(api.availability).mockResolvedValue(payload(1));
    renderDialog();
    expect(await screen.findByTestId('availability-chart')).toHaveTextContent('lazy-chart:1');
    expect(screen.getByText('模型可用性')).toBeInTheDocument();
  });

  it('窗口内无调用记录时保持既有空态，不触发图表渲染', async () => {
    vi.mocked(api.availability).mockResolvedValue(payload(0));
    renderDialog();
    expect(await screen.findByTestId('availability-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('availability-chart')).toBeNull();
  });

  it('图表 chunk 加载失败时的局部兜底为 ErrorState，不替换整页', () => {
    render(<AvailabilityChartsFallback />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('可用性图表加载失败');
    expect(alert).toHaveTextContent('列表与其他操作不受影响');
  });
});
