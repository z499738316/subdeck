/**
 * 看板「读数」分区组件测试（Phase 3 批 3，02-ui §4.3 / AC-04）：
 * 停用不请求、空数据不进错误态、部分缺数据（null 保留不补零）、单指标整窗缺、
 * 三图表（line / bar / stat）、千分位与单位只取 display.unit、「图表｜数据表」切换、
 * 404 / 422 / 其他错误与重试、畸形 summary 防御。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: {
    outputList: vi.fn(),
    outputGet: vi.fn(),
    outputReadings: vi.fn(),
  },
  aiWorkbenchConfigApi: {},
}));

vi.mock('@/components/common/lazy-chart-body', async () => {
  const React = await import('react');
  return {
    ChartLoadingPlaceholder: () => React.createElement('div', { 'data-testid': 'chart-loading' }),
    LazyChartBody: (props: Record<string, unknown>) =>
      React.createElement('div', {
        role: 'img',
        'aria-label': props.ariaLabel,
        'data-chart-type': props.type,
        'data-values': JSON.stringify(props.data),
        'data-series': JSON.stringify(props.series),
      }),
  };
});

import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { ApiError } from '@/lib/errors';
import type { OutputReadings as Readings } from './use-outputs';
import { OutputReadings } from './output-readings';

const readingsMock = aiWorkbenchApi.outputReadings as unknown as ReturnType<typeof vi.fn>;
const NOW = new Date(2026, 11, 28, 9, 5).getTime();
const HOUR = 3_600_000;

type Metric = Readings['metrics'][number];

function metric(overrides: Partial<Metric> = {}): Metric {
  return {
    key: 'traffic.requests',
    points: [
      { at: NOW - HOUR, value: 10 },
      { at: NOW, value: 20 },
    ],
    summary: { total: 30, peak: 20, trough: 10 },
    missing: false,
    ...overrides,
  };
}

function readings(overrides: Partial<Readings> = {}): Readings {
  return {
    outputId: 7,
    range: '24h',
    granularityMs: HOUR,
    generatedAt: NOW,
    windowStart: NOW - 24 * HOUR,
    windowEnd: NOW,
    coverageStart: NOW - 24 * HOUR,
    empty: false,
    coverageNote: null,
    metrics: [metric()],
    ...overrides,
  };
}

function renderReadings(options: { enabled?: boolean; definition?: unknown; id?: number }): void {
  renderWithProviders(
    <OutputReadings
      outputId={options.id ?? 7}
      enabled={options.enabled ?? true}
      definition={options.definition ?? { display: { chart: 'line' } }}
    />,
  );
}

async function statusError(status: number): Promise<ApiError> {
  return new ApiError({ message: `HTTP ${status}`, status, code: 'test' });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('取数时机与停用态', () => {
  it('启用时请求一次，参数只含路径编号（无 query / params）', async () => {
    readingsMock.mockResolvedValue({ data: readings() });
    renderReadings({});
    await waitFor(() => expect(readingsMock).toHaveBeenCalledTimes(1));
    expect(readingsMock.mock.calls[0][0]).toBe(7);
    const options = readingsMock.mock.calls[0][1] as Record<string, unknown>;
    expect(options).not.toHaveProperty('query');
    expect(options).not.toHaveProperty('params');
    expect(Object.keys(options).filter((key) => key !== 'signal')).toEqual([]);
    await screen.findByRole('img');
    expect(readingsMock).toHaveBeenCalledTimes(1);
  });

  it('停用时完全不请求并显示停用说明', async () => {
    readingsMock.mockResolvedValue({ data: readings() });
    renderReadings({ enabled: false });
    expect(screen.getByTestId('output-readings-disabled')).toHaveTextContent(
      '停用中 · 启用后展示读数',
    );
    await waitFor(() => expect(readingsMock).not.toHaveBeenCalled());
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('缺数据形状：无数据与整窗缺', () => {
  it('empty=true 显示无数据 + coverageNote，不进失败态、无图表', async () => {
    readingsMock.mockResolvedValue({
      data: readings({ empty: true, coverageNote: '数据仅覆盖 12-20 至 12-28', metrics: [] }),
    });
    renderReadings({});
    const empty = await screen.findByTestId('output-readings-empty');
    expect(empty).toHaveTextContent('该时间窗口内没有数据');
    expect(empty).toHaveTextContent('数据仅覆盖 12-20 至 12-28');
    expect(screen.queryByTestId('output-readings-error')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByTestId('output-readings-tabs')).toBeNull();
  });
});

describe('缺数据形状：部分缺数据', () => {
  it.each(['line', 'bar'] as const)(
    '%s：部分缺数据保留 null、图下缺数据数、每指标一图与 tone 序号',
    async (chart) => {
      readingsMock.mockResolvedValue({
        data: readings({
          metrics: [
            metric({
              key: 'traffic.requests',
              points: [
                { at: NOW - 2 * HOUR, value: 1 },
                { at: NOW - HOUR, value: null },
                { at: NOW, value: 3 },
              ],
              summary: { total: 4, peak: 3, trough: 1 },
              missing: true,
            }),
            metric({
              key: 'traffic.bytes',
              points: [
                { at: NOW - HOUR, value: 100 },
                { at: NOW, value: 200 },
              ],
              summary: { total: 300, peak: 200, trough: 100 },
            }),
          ],
        }),
      });
      renderReadings({ definition: { display: { chart } } });
      const imgs = await screen.findAllByRole('img');
      expect(imgs).toHaveLength(2);
      expect(imgs[0].getAttribute('data-chart-type')).toBe(chart);
      const values = JSON.parse(imgs[0].getAttribute('data-values') ?? '[]') as Array<{
        label: string;
        value: number | null;
      }>;
      expect(values.map((item) => item.value)).toEqual([1, null, 3]);
      const series0 = JSON.parse(imgs[0].getAttribute('data-series') ?? '[]') as Array<{
        key: string;
        tone: number;
      }>;
      expect(series0[0]).toMatchObject({ key: 'value', tone: 1 });
      const series1 = JSON.parse(imgs[1].getAttribute('data-series') ?? '[]') as Array<{
        tone: number;
      }>;
      expect(series1[0].tone).toBe(2);
      const values1 = JSON.parse(imgs[1].getAttribute('data-values') ?? '[]') as Array<{
        value: number | null;
      }>;
      expect(values1.map((item) => item.value)).toEqual([100, 200]);
      const partial = screen.getAllByTestId('output-readings-partial');
      expect(partial).toHaveLength(1);
      expect(partial[0]).toHaveTextContent('有 1 个时段缺数据');
      expect(imgs[0].getAttribute('aria-label')).toContain('1 个时段缺数据');
    },
  );
});

describe('缺数据形状：整窗缺与畸形 summary', () => {
  it('单指标整窗缺数据：缺数据占位 + coverageNote，不渲染图表', async () => {
    readingsMock.mockResolvedValue({
      data: readings({
        coverageNote: '数据仅覆盖最近 3 天',
        metrics: [metric({ missing: true, points: [], summary: null })],
      }),
    });
    renderReadings({});
    const missing = await screen.findByTestId('output-readings-missing');
    expect(missing).toHaveTextContent('缺数据');
    expect(missing).toHaveTextContent('数据仅覆盖最近 3 天');
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByTestId('output-readings-error')).toBeNull();
  });

  it('畸形 summary（字符串 / 字段非数）按缺数据处理不崩溃', async () => {
    readingsMock.mockResolvedValue({
      data: readings({
        metrics: [
          metric({ missing: true, points: [], summary: 'x' }),
          metric({
            key: 'traffic.bytes',
            points: [{ at: NOW, value: 5 }],
            summary: { total: 'x', peak: 1, trough: 1 },
            missing: false,
          }),
        ],
      }),
    });
    renderReadings({ definition: { display: { chart: 'line' } } });
    await screen.findByTestId('output-readings-missing');
    const img = await screen.findByRole('img');
    expect(img.getAttribute('aria-label')).toContain('合计 —');
    const values = JSON.parse(img.getAttribute('data-values') ?? '[]') as Array<{
      value: number | null;
    }>;
    expect(values.map((item) => item.value)).toEqual([5]);
  });
});

describe('stat 单值块', () => {
  it('显示合计 / 峰值 / 谷值 / 单位、千分位与 role=group aria-label，不显示切换', async () => {
    readingsMock.mockResolvedValue({
      data: readings({
        metrics: [
          metric({
            key: 'traffic.bytes',
            summary: { total: 1234567, peak: 2000000, trough: 100 },
          }),
        ],
      }),
    });
    renderReadings({ definition: { display: { chart: 'stat', unit: 'TB' } } });
    const block = await screen.findByTestId('output-readings-stat');
    expect(block.getAttribute('role')).toBe('group');
    expect(block.getAttribute('aria-label')).toContain('流量字节数');
    expect(block.getAttribute('aria-label')).toContain('近 24 小时');
    expect(block.getAttribute('aria-label')).toContain('合计 1234567TB');
    expect(block).toHaveTextContent('1,234,567');
    expect(block).toHaveTextContent('2,000,000');
    expect(block).toHaveTextContent('100');
    expect(block).toHaveTextContent('TB');
    expect(block).toHaveTextContent('峰值');
    expect(block).toHaveTextContent('谷值');
    expect(screen.queryByTestId('output-readings-tabs')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('单位只来自 display.unit：未填无单位、不做字节换算', async () => {
    readingsMock.mockResolvedValue({
      data: readings({
        metrics: [
          metric({
            key: 'traffic.bytes',
            summary: { total: 1234567, peak: 2000000, trough: 100 },
          }),
        ],
      }),
    });
    renderReadings({ definition: { display: { chart: 'stat' } } });
    const block = await screen.findByTestId('output-readings-stat');
    expect(block.getAttribute('aria-label')).toBe('流量字节数 近 24 小时，合计 1234567');
    expect(block.textContent).not.toMatch(/KB|MB|GB|TB/);
  });
});

describe('「图表｜数据表」分段', () => {
  it('切数据表：5 列、每指标一行、summary 空三列「—」、缺数据时段数、caption 与单位行、无输入控件', async () => {
    readingsMock.mockResolvedValue({
      data: readings({
        metrics: [
          metric({
            key: 'traffic.requests',
            points: [
              { at: NOW - 2 * HOUR, value: 1 },
              { at: NOW - HOUR, value: null },
              { at: NOW, value: null },
            ],
            summary: { total: 1234567, peak: 2000000, trough: 100 },
            missing: true,
          }),
          metric({
            key: 'ai.cost',
            points: [
              { at: NOW - HOUR, value: 5 },
              { at: NOW, value: null },
            ],
            summary: null,
            missing: true,
          }),
        ],
      }),
    });
    renderReadings({ definition: { display: { chart: 'line', unit: 'TB' } } });
    await screen.findAllByRole('img');
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: '数据表' }));
    expect(screen.getByTestId('output-readings-table')).toBeTruthy();
    const tableWrap = await screen.findByTestId('output-readings-table');
    expect(tableWrap).toHaveTextContent('单位：TB');
    // 4.38.0 遗留清尾（S6）：同页新增逐桶明细表后按可访问名取汇总表，语义不变。
    const table = screen.getByRole('table', { name: '近 24 小时 读数汇总' });
    expect(table.querySelector('caption')).toHaveTextContent('近 24 小时 读数汇总');
    expect(table.querySelectorAll('thead th')).toHaveLength(5);
    const rows = table.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    const first = Array.from(rows[0].querySelectorAll('th, td')).map((cell) => cell.textContent);
    expect(first[0]).toBe('访问请求数');
    expect(first.slice(1)).toEqual(['1,234,567', '2,000,000', '100', '2']);
    const second = Array.from(rows[1].querySelectorAll('th, td')).map((cell) => cell.textContent);
    expect(second[0]).toBe('AI 费用（估算）');
    expect(second.slice(1)).toEqual(['—', '—', '—', '1']);
    const readingsRoot = screen.getByTestId('output-readings');
    expect(readingsRoot.querySelectorAll('input, select, textarea')).toHaveLength(0);
  });
});

describe('错误态', () => {
  it('404 → 产出不存在', async () => {
    readingsMock.mockRejectedValue(await statusError(404));
    renderReadings({});
    expect(await screen.findByText('产出不存在')).toBeInTheDocument();
    expect(screen.queryByTestId('output-readings-error')).toBeNull();
  });

  it('422 → 该产出不是看板组件', async () => {
    readingsMock.mockRejectedValue(await statusError(422));
    renderReadings({});
    expect(await screen.findByText('该产出不是看板组件')).toBeInTheDocument();
    expect(screen.queryByTestId('output-readings-error')).toBeNull();
  });

  it('其他错误 → 读数读取失败 + 重试恢复', async () => {
    readingsMock
      .mockRejectedValueOnce(await statusError(500))
      .mockResolvedValueOnce({ data: readings() });
    renderReadings({});
    const error = await screen.findByTestId('output-readings-error');
    expect(error).toHaveTextContent('读数读取失败');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByRole('img');
    await waitFor(() => expect(readingsMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('output-readings-error')).toBeNull();
  });
});

const DETAIL_START = new Date(2026, 11, 22, 12, 0).getTime();
const DETAIL_STEP = 6 * HOUR;

function detailReadings(): Readings {
  return readings({
    range: '7d',
    granularityMs: DETAIL_STEP,
    metrics: [
      metric({
        key: 'traffic.requests',
        points: [
          { at: DETAIL_START, value: 1000 },
          { at: DETAIL_START + DETAIL_STEP, value: null },
          { at: DETAIL_START + 2 * DETAIL_STEP, value: 2500 },
        ],
        summary: { total: 3500, peak: 2500, trough: 1000 },
        missing: true,
      }),
      metric({ key: 'traffic.bytes', points: [], summary: null, missing: true }),
    ],
  });
}

async function openDetailTables(data: Readings, chart = 'bar'): Promise<void> {
  readingsMock.mockResolvedValue({ data });
  renderReadings({ definition: { display: { chart, unit: 'TB' } } });
  await screen.findAllByRole('img');
  await userEvent.setup().click(screen.getByRole('tab', { name: '数据表' }));
}

describe('「数据表」逐桶明细（U4）：结构与缺数据', () => {
  it('汇总表下每指标一张明细表：列、caption、null「— · 缺数据」、千分位 + 单位、整窗缺占位', async () => {
    await openDetailTables(detailReadings());
    const detail = screen.getByTestId('output-readings-detail');
    expect(within(detail).getAllByRole('table')).toHaveLength(1);
    const table = screen.getByTestId('output-readings-detail-table');
    expect(table).toHaveAttribute('data-metric', 'traffic.requests');
    expect(table.querySelector('caption')).toHaveTextContent('访问请求数 逐桶明细');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((node) => node.textContent),
    ).toEqual(['时段', '数值']);
    const rows = table.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(3);
    expect(
      Array.from(rows).map((row) =>
        Array.from(row.querySelectorAll('th, td')).map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['12/22 12:00', '1,000 TB'],
      ['12/22 18:00', '— · 缺数据'],
      ['12/23 00:00', '2,500 TB'],
    ]);
    expect(within(detail).getByTestId('output-readings-missing')).toHaveTextContent('流量字节数');
    expect(detail.querySelectorAll('input, select, textarea, button')).toHaveLength(0);
  });
});

describe('「数据表」逐桶明细（U4）：超 30 点与未知指标键', () => {
  it('31 点样本：只显示前 30 行并标注；未知指标键 data-metric 用序号', async () => {
    const base = new Date(2026, 11, 1, 0, 0).getTime();
    const points = Array.from({ length: 31 }, (_, index) => ({
      at: base + index * HOUR,
      value: index * 10,
    }));
    await openDetailTables(
      readings({
        granularityMs: HOUR,
        metrics: [metric({ key: 'custom.metric' as Metric['key'], points, missing: false })],
      }),
      'line',
    );
    const table = screen.getByTestId('output-readings-detail-table');
    expect(table).toHaveAttribute('data-metric', '0');
    expect(table.querySelectorAll('tbody tr')).toHaveLength(30);
    expect(screen.getByTestId('output-readings-detail-truncated')).toHaveTextContent(
      '仅显示前 30 个时段',
    );
    const lastRow = table.querySelectorAll('tbody tr')[29];
    expect(Array.from(lastRow.querySelectorAll('th, td')).map((cell) => cell.textContent)).toEqual([
      '05:00',
      '290 TB',
    ]);
  });
});

describe('「数据表」逐桶明细（U4）：无单位与空窗', () => {
  it('无单位时数值不带后缀', async () => {
    readingsMock.mockResolvedValue({
      data: readings({
        metrics: [
          metric({ points: [{ at: NOW, value: 0 }], summary: { total: 0, peak: 0, trough: 0 } }),
        ],
      }),
    });
    renderReadings({ definition: { display: { chart: 'line' } } });
    await screen.findAllByRole('img');
    await userEvent.setup().click(screen.getByRole('tab', { name: '数据表' }));
    const table = screen.getByTestId('output-readings-detail-table');
    expect(table.querySelector('tbody td')?.textContent).toBe('0');
    expect(screen.queryByText('单位：')).toBeNull();
  });
});

describe('「数据表」逐桶明细（U4）：空窗与 stat', () => {
  it('empty=true 不渲染页签与明细', async () => {
    readingsMock.mockResolvedValue({ data: readings({ empty: true, metrics: [] }) });
    renderReadings({ id: 8, definition: { display: { chart: 'line' } } });
    expect(await screen.findByTestId('output-readings-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('output-readings-detail')).toBeNull();
  });

  it('stat 图表仍无页签、无明细表', async () => {
    readingsMock.mockResolvedValue({ data: readings() });
    renderReadings({ definition: { display: { chart: 'stat' } } });
    expect(await screen.findByTestId('output-readings-stat')).toBeInTheDocument();
    expect(screen.queryByTestId('output-readings-tabs')).toBeNull();
    expect(screen.queryByTestId('output-readings-detail')).toBeNull();
  });
});
