import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { renderWithProviders } from '@/test/utils';
import { AvailabilityChartsFallback, AvailabilityDialog } from './availability-dialog';

vi.mock('@/lib/api', () => ({ api: { availability: vi.fn() } }));
vi.mock('./availability-charts', () => ({
  AvailabilityCharts: ({ data }: { data: { totals: { attempted: number } } }) => (
    <div data-testid="availability-chart">lazy-chart:{data.totals.attempted}</div>
  ),
}));

const RESOURCE: ResourceSummary = {
  id: 7,
  slug: 'demo-ai',
  name: 'AI 模型 A',
  kind: 'ai_model',
  revision: 1,
  ai: {
    model: 'demo-model',
    modelType: 'chat',
    models: [
      {
        model: 'demo-model',
        mappings: ['demo-model', 'demo-alias'],
        enabled: true,
        type: 'chat',
        endpoints: [],
      },
      {
        model: 'demo-embed',
        mappings: ['demo-embed'],
        enabled: true,
        type: 'embedding',
        endpoints: [],
      },
    ],
  },
};

const EMPTY_RESOURCE: ResourceSummary = {
  ...RESOURCE,
  id: 8,
  slug: 'empty-ai',
  name: '空集群',
  ai: { model: '', modelType: 'chat', models: [] },
};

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
    data: {
      resourceId: 7,
      resourceName: 'AI 模型 A',
      model: 'demo-model',
      range: '24h',
      since: '2026-11-24T00:00:00.000Z',
      labels: [],
      buckets: [],
      current: totals(attempted),
      totals: totals(attempted),
    },
  };
}

function renderDialog(resource: ResourceSummary = RESOURCE) {
  return renderWithProviders(
    <AvailabilityDialog
      resource={resource}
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

  it('图表 chunk 加载失败时的局部兜底为 ErrorState，带重试/刷新且不替换整页', () => {
    const onRetry = vi.fn();
    render(<AvailabilityChartsFallback onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('图表加载失败');
    expect(alert).toHaveTextContent('图表组件暂时无法加载，可展开数据表查看数据。');
    const retry = screen.getByRole('button', { name: '重试' });
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('AvailabilityDialog 按对外名过滤', () => {
  it('默认首个映射：请求与 query key 带 model，描述显示选中映射', async () => {
    vi.mocked(api.availability).mockResolvedValue(payload(1));
    const { queryClient } = renderDialog();
    await waitFor(() =>
      expect(api.availability).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ range: '24h', model: 'demo-model' }),
      ),
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryData(
          queryKeys.resourceAvailability(7, { range: '24h', model: 'demo-model' }),
        ),
      ).toBeTruthy(),
    );
    expect(screen.getByTestId('availability-scope')).toHaveTextContent('AI 模型 A · demo-model');
    expect(screen.getByRole('combobox', { name: '可用性模型' })).toHaveTextContent('demo-model');
  });

  it('切换映射/全部模型后重新查询，请求参数与 query key 同步', async () => {
    const user = userEvent.setup();
    vi.mocked(api.availability).mockResolvedValue(payload(1));
    const { queryClient } = renderDialog();
    await waitFor(() => expect(api.availability).toHaveBeenCalled());

    await user.click(screen.getByRole('combobox', { name: '可用性模型' }));
    await user.click(await screen.findByRole('option', { name: 'demo-embed' }));
    await waitFor(() =>
      expect(api.availability).toHaveBeenLastCalledWith(
        7,
        expect.objectContaining({ model: 'demo-embed' }),
      ),
    );
    expect(screen.getByTestId('availability-scope')).toHaveTextContent('AI 模型 A · demo-embed');

    await user.click(screen.getByRole('combobox', { name: '可用性模型' }));
    await user.click(await screen.findByRole('option', { name: '全部模型' }));
    await waitFor(() => {
      const last = vi.mocked(api.availability).mock.calls.at(-1);
      expect(last?.[1]).not.toHaveProperty('model');
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryData(queryKeys.resourceAvailability(7, { range: '24h' })),
      ).toBeTruthy(),
    );
    expect(screen.getByTestId('availability-scope')).toHaveTextContent('AI 模型 A · 全部模型');
  });
});

describe('AvailabilityDialog 按对外名过滤 · 空态与无模型', () => {
  it('没有模型时只有「全部模型」并给出提示，请求不带 model', async () => {
    vi.mocked(api.availability).mockResolvedValue(payload(0));
    const { queryClient } = renderDialog(EMPTY_RESOURCE);
    expect(screen.getByRole('combobox', { name: '可用性模型' })).toBeDisabled();
    expect(screen.getByText('该集群还没有模型，按资源汇总')).toBeInTheDocument();
    expect(screen.getByTestId('availability-scope')).toHaveTextContent('空集群 · 全部模型');
    await waitFor(() => {
      const last = vi.mocked(api.availability).mock.calls.at(-1);
      expect(last?.[1]).not.toHaveProperty('model');
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryData(queryKeys.resourceAvailability(8, { range: '24h' })),
      ).toBeTruthy(),
    );
  });

  it('选中模型无调用时空态文案带模型名', async () => {
    vi.mocked(api.availability).mockResolvedValue(payload(0));
    renderDialog();
    expect(await screen.findByTestId('availability-empty')).toHaveTextContent(
      '模型 demo-model 在所选范围内没有调用记录',
    );
  });
});
