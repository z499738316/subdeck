import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChartPanel, type ChartSeries } from './chart-panel';

const SERIES: ChartSeries[] = [{ key: 'value', label: 'CPU', tone: 1 }];
const DATA = [
  { label: '10:00', value: 12.3 },
  { label: '10:01', value: 13.1 },
];

describe('ChartPanel 可选扩展', () => {
  it('默认调用行为不变：有数据画图、无 role=img、默认显示数据表', () => {
    render(<ChartPanel title="CPU" data={DATA} series={SERIES} type="line" />);
    expect(screen.getByTestId('chart-data-table')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('chartAriaLabel 有数据时提供文本替代；空数据不设置 role=img', () => {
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
    const image = screen.getByRole('img');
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
  });
});
