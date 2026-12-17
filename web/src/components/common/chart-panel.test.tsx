import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChartPanel, type ChartSeries } from './chart-panel';

const SERIES: ChartSeries[] = [{ key: 'value', label: 'CPU', tone: 1 }];
const DATA = [
  { label: '10:00', value: 12.3 },
  { label: '10:01', value: 13.1 },
];

function loadingStatus() {
  return screen.queryByTestId('chart-loading');
}

async function waitForChartBody() {
  await waitFor(() => expect(loadingStatus()).toBeNull());
}

describe('ChartPanel 可选扩展', () => {
  it('默认调用行为不变：有数据画图、无 role=img、默认显示数据表', async () => {
    render(<ChartPanel title="CPU" data={DATA} series={SERIES} type="line" />);
    expect(screen.getByTestId('chart-data-table')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    await waitForChartBody();
  });

  it('chartAriaLabel 有数据时提供文本替代；空数据不设置 role=img', async () => {
    const { rerender } = render(
      <ChartPanel
        title="CPU"
        data={DATA}
        series={SERIES}
        type="line"
        table={false}
        chartAriaLabel="CPU 使用率折线图，24 小时，最近 13.1%。"
      />,
    );
    const image = await screen.findByRole('img');
    expect(image).toHaveAttribute('aria-label', 'CPU 使用率折线图，24 小时，最近 13.1%。');
    expect(screen.queryByTestId('chart-data-table')).not.toBeInTheDocument();
    rerender(
      <ChartPanel
        title="CPU"
        data={[]}
        series={SERIES}
        type="line"
        chartAriaLabel="CPU 使用率折线图，暂无数据"
      />,
    );
    expect(screen.getByTestId('chart-empty')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('表头用 series label；缺失值显示 — 而不是 0', async () => {
    render(
      <ChartPanel
        title="负载"
        data={[
          { label: '10:00', load1: 0.5, load5: null },
          { label: '10:01', load1: null, load5: 0.8 },
        ]}
        series={[
          { key: 'load1', label: '1 分钟', tone: 1 },
          { key: 'load5', label: '5 分钟', tone: 2 },
        ]}
        type="line"
      />,
    );
    await userEvent.click(screen.getByTestId('chart-data-table'));
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('1 分钟');
    expect(table).toHaveTextContent('5 分钟');
    const rows = table.querySelectorAll('tbody tr');
    expect(rows[0].children[2]).toHaveTextContent('—');
    expect(rows[1].children[1]).toHaveTextContent('—');
    await waitForChartBody();
  });
});

describe('ChartPanel 懒加载占位', () => {
  it('加载中显示同尺寸骨架 role=status，面板头与数据表保持可用', async () => {
    render(
      <ChartPanel
        title="CPU"
        summary="摘要保持可见"
        data={DATA}
        series={SERIES}
        type="line"
        height={180}
        chartAriaLabel="CPU 图表"
      />,
    );
    const status = screen.getByTestId('chart-loading');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveAttribute('aria-label', '正在加载图表');
    expect(status.className).toContain('h-full');
    expect(status.querySelectorAll('.sd-skeleton').length).toBeGreaterThan(0);
    const canvas = status.closest('.sd-chart') as HTMLElement;
    expect(canvas.getAttribute('style')).toContain('height: 180px');
    expect(screen.getByText('摘要保持可见')).toBeInTheDocument();
    expect(screen.getByTestId('chart-data-table')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'CPU 图表' })).toBeInTheDocument();
    await waitForChartBody();
  });

  it('默认画布高度使用 300/220 响应式类，占位填满容器', () => {
    render(<ChartPanel title="负载" data={DATA} series={SERIES} type="bar" />);
    const status = screen.getByTestId('chart-loading');
    const canvas = status.closest('.sd-chart') as HTMLElement;
    expect(canvas.className).toContain('h-[300px]');
    expect(canvas.className).toContain('max-md:h-[220px]');
  });
});
