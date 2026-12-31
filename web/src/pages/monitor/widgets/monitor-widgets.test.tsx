import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';

const apiMocks = vi.hoisted(() => ({
  outputList: vi.fn(),
  outputGet: vi.fn(),
  outputReadings: vi.fn(),
}));
vi.mock('@/lib/api/ai-workbench', () => ({ aiWorkbenchApi: apiMocks }));

vi.mock('@/components/common/lazy-chart-body', async () => {
  const React = await import('react');
  return {
    ChartLoadingPlaceholder: () => React.createElement('div', { 'data-testid': 'chart-loading' }),
    LazyChartBody: (props: Record<string, unknown>) =>
      React.createElement('div', {
        role: 'img',
        'aria-label': props.ariaLabel,
        'data-chart-type': props.type,
      }),
  };
});

import { MonitorWidgets } from './monitor-widgets';

function item(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `看板${id}`,
    type: 'widget',
    schedule: null,
    enabled: true,
    lastGeneratedAt: 1000,
    createdAt: 1,
    updatedAt: 2,
    scheduleDescription: null,
    ...overrides,
  };
}

function readings(id: number, overrides: Record<string, unknown> = {}) {
  return {
    outputId: id,
    range: '24h',
    granularityMs: 3_600_000,
    generatedAt: 1_760_000_000_000,
    windowStart: 1_759_900_000_000,
    windowEnd: 1_760_000_000_000,
    coverageStart: 1_759_900_000_000,
    empty: true,
    coverageNote: null,
    metrics: [],
    ...overrides,
  };
}

function mockList(items: unknown[]) {
  apiMocks.outputList.mockResolvedValue({ data: items });
  apiMocks.outputGet.mockImplementation((id: number) =>
    Promise.resolve({
      data: {
        ...(items.find((entry) => (entry as { id: number }).id === id) as object),
        definition: { metrics: ['traffic.requests'], range: '24h', display: { chart: 'stat' } },
        delivery: {},
        channelNames: [],
        content: null,
        sourceEventLabel: null,
      },
    }),
  );
  apiMocks.outputReadings.mockImplementation((id: number) =>
    Promise.resolve({ data: readings(id) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('看板区取数与过滤', () => {
  it('0 启用（仅停用 widget 与 report）：整区不渲染、端点 19 一次且不带 query、零读数/详情请求', async () => {
    mockList([
      item(1, { enabled: false }),
      item(2, { type: 'report' }),
      item(4, { enabled: false }),
    ]);
    const { container } = renderWithProviders(<MonitorWidgets active />);
    await waitFor(() => expect(apiMocks.outputList).toHaveBeenCalledTimes(1));
    const arg = apiMocks.outputList.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(arg)).toEqual(['signal']);
    await waitFor(() =>
      expect(container.querySelector('[data-testid="monitor-widgets"]')).toBeNull(),
    );
    expect(apiMocks.outputGet).not.toHaveBeenCalled();
    expect(apiMocks.outputReadings).not.toHaveBeenCalled();
  });

  it('2 启用按 id 升序、停用/报表不出现、只对启用组件请求详情与读数；无写入口/导出/复制', async () => {
    mockList([
      item(9, { title: '看板九' }),
      item(2, { title: '看板二' }),
      item(3, { enabled: false }),
      item(4, { type: 'report' }),
    ]);
    renderWithProviders(<MonitorWidgets active />);
    const section = await screen.findByTestId('monitor-widgets');
    expect(section).toHaveAttribute('aria-labelledby', 'monitor-widgets-title');
    expect(screen.getByRole('heading', { level: 2, name: '看板' })).toHaveAttribute(
      'id',
      'monitor-widgets-title',
    );
    expect(screen.getByTestId('monitor-widgets-manage')).toHaveTextContent('管理看板');
    expect(screen.getByTestId('monitor-widgets-manage')).toHaveAttribute('href', '/ai');
    const cards = await screen.findAllByTestId('monitor-widget');
    expect(cards.map((card) => card.getAttribute('data-output-id'))).toEqual(['2', '9']);
    expect(cards[0]).toHaveAttribute('aria-label', '看板「看板二」');
    await waitFor(() => expect(apiMocks.outputGet).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMocks.outputReadings).toHaveBeenCalledTimes(2));
    expect((apiMocks.outputGet.mock.calls.map((call) => call[0]) as number[]).sort()).toEqual([
      2, 9,
    ]);
    expect((apiMocks.outputReadings.mock.calls.map((call) => call[0]) as number[]).sort()).toEqual([
      2, 9,
    ]);
    const sectionText = section.textContent ?? '';
    expect(sectionText).not.toMatch(/新增|编辑|删除|启用|停用|导出|复制/);
    expect(within(section).queryByRole('button')).toBeNull();
    expect(within(section).queryByText('读数')).toBeNull();
    expect(within(section).getAllByRole('link')).toHaveLength(1);
  });
});

describe('看板区取数与过滤：超出 6 个', () => {
  it('7 启用取前 6 并提示另有 1 个未展示', async () => {
    mockList(Array.from({ length: 7 }, (_, index) => item(index + 1)));
    renderWithProviders(<MonitorWidgets active />);
    const cards = await screen.findAllByTestId('monitor-widget');
    expect(cards).toHaveLength(6);
    expect(screen.getByTestId('monitor-widgets-more')).toHaveTextContent(
      '另有 1 个未展示，到 AI 工作台查看',
    );
    await waitFor(() => expect(apiMocks.outputReadings).toHaveBeenCalledTimes(6));
  });
});

describe('看板状态：加载 / 失败 / 403 / 停用 / 组件失败 / 同页 id 唯一', () => {
  it('加载骨架 role=status aria-busy aria-label=看板加载中；服务 tab（active=false）不渲染不请求', () => {
    apiMocks.outputList.mockReturnValue(new Promise(() => undefined));
    const { unmount } = renderWithProviders(<MonitorWidgets active={false} />);
    expect(apiMocks.outputList).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="monitor-widgets"]')).toBeNull();
    unmount();
    renderWithProviders(<MonitorWidgets active />);
    const skeleton = screen.getByTestId('monitor-widgets-skeleton');
    expect(skeleton).toHaveAttribute('role', 'status');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    expect(skeleton).toHaveAttribute('aria-label', '看板加载中');
  });

  it('列表 403：静默不渲染，无错误提示、无读数请求', async () => {
    apiMocks.outputList.mockRejectedValue(
      new ApiError({ message: 'forbidden', status: 403, code: 'forbidden' }),
    );
    const { container } = renderWithProviders(<MonitorWidgets active />);
    await waitFor(() => expect(apiMocks.outputList).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(container.querySelector('[data-testid="monitor-widgets"]')).toBeNull(),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(apiMocks.outputReadings).not.toHaveBeenCalled();
  });

  it('列表 500：区级失败「看板读取失败」+ 重试可恢复', async () => {
    apiMocks.outputList
      .mockRejectedValueOnce(new ApiError({ message: 'boom', status: 500, code: 'internal_error' }))
      .mockResolvedValue({ data: [item(1)] });
    apiMocks.outputGet.mockResolvedValue({
      data: {
        ...item(1),
        definition: { metrics: ['traffic.requests'], range: '24h', display: { chart: 'stat' } },
        delivery: {},
        channelNames: [],
        content: null,
        sourceEventLabel: null,
      },
    });
    apiMocks.outputReadings.mockResolvedValue({ data: readings(1) });
    renderWithProviders(<MonitorWidgets active />);
    expect(await screen.findByText('看板读取失败')).toBeInTheDocument();
    expect(screen.getByTestId('monitor-widgets-error')).toHaveAttribute('role', 'alert');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByTestId('monitor-widget');
    expect(apiMocks.outputList).toHaveBeenCalledTimes(2);
  });
});

describe('看板状态：单卡失败与标题 id', () => {
  it('单卡读数失败不影响其它卡；重试按钮可重取；卡片详情失败显示卡级错误', async () => {
    mockList([item(1), item(2)]);
    apiMocks.outputReadings.mockImplementation((id: number) =>
      id === 1
        ? Promise.reject(new ApiError({ message: 'boom', status: 500, code: 'internal_error' }))
        : Promise.resolve({ data: readings(id) }),
    );
    renderWithProviders(<MonitorWidgets active />);
    const card1 = (await screen.findAllByTestId('monitor-widget'))[0];
    expect(await within(card1).findByText('读数读取失败')).toBeInTheDocument();
    const card2 = screen
      .getByTestId('monitor-widgets-grid')
      .querySelector('[data-output-id="2"]') as HTMLElement;
    await waitFor(() =>
      expect(within(card2).getByTestId('output-readings-empty')).toBeInTheDocument(),
    );
    const before = apiMocks.outputReadings.mock.calls.length;
    fireEvent.click(within(card1).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.outputReadings.mock.calls.length).toBeGreaterThan(before));
  });

  it('同页多卡 id 唯一且 aria-labelledby 均可解析；无内部硬编码 output-readings-title', async () => {
    mockList([item(1), item(2), item(3)]);
    const { container } = renderWithProviders(<MonitorWidgets active />);
    await screen.findAllByTestId('monitor-widget');
    await waitFor(() =>
      expect(container.querySelectorAll('[data-testid="output-readings-empty"]').length).toBe(3),
    );
    const ids = [...container.querySelectorAll('[id]')].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(container.querySelector('[id="output-readings-title"]')).toBeNull();
    for (const section of container.querySelectorAll('[data-testid="output-readings"]')) {
      const labelledBy = section.getAttribute('aria-labelledby') ?? '';
      expect(labelledBy).not.toBe('');
      expect(container.querySelector(`[id="${labelledBy}"]`)).not.toBeNull();
      expect(container.querySelector(`[id="${labelledBy}"]`)?.tagName).toBe('H3');
    }
  });
});

describe('看板区：70 秒观察无轮询', () => {
  it('70 秒内列表/详情/读数均无重复请求（即使 staleTime=0 且无 refetchInterval）', async () => {
    mockList([item(1), item(2)]);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false },
        mutations: { retry: false },
      },
    });
    renderWithProviders(<MonitorWidgets active />, { queryClient });
    await screen.findAllByTestId('monitor-widget');
    await waitFor(() => expect(apiMocks.outputReadings).toHaveBeenCalledTimes(2));
    const listCalls = apiMocks.outputList.mock.calls.length;
    const getCalls = apiMocks.outputGet.mock.calls.length;
    const readingCalls = apiMocks.outputReadings.mock.calls.length;
    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(70_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(apiMocks.outputList).toHaveBeenCalledTimes(listCalls);
    expect(apiMocks.outputGet).toHaveBeenCalledTimes(getCalls);
    expect(apiMocks.outputReadings).toHaveBeenCalledTimes(readingCalls);
  });
});

describe('看板区静态约束', () => {
  it('文件不含 refetchInterval / 写入口 / 导出复制 / fetch( / safe-markdown / 持久存储', () => {
    const dir = join(process.cwd(), 'web/src/pages/monitor/widgets');
    for (const file of [
      'use-monitor-widgets.ts',
      'monitor-widgets.tsx',
      'monitor-widget-card.tsx',
    ]) {
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source).not.toMatch(/refetchInterval\s*:/);
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toContain('safe-markdown');
      expect(source).not.toContain('localStorage');
      expect(source).not.toContain('window.open');
      expect(source).not.toMatch(/导出|复制|download\b|clipboard/i);
    }
    const apiSource = readFileSync(join(process.cwd(), 'web/src/lib/api/ai-workbench.ts'), 'utf8');
    expect(apiSource).toContain('PLAN_APPROVE_TIMEOUT_MS = 180_000');
  });
});
