import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChartPanel } from './chart-panel';

/*
 * 模拟懒加载 chunk 失败：动态 import 的 chart-body 导出 getter 抛错，
 * 验证同区域错误态、数据表保持可用、重试不白屏/不冒泡。
 */
vi.mock('./chart-body', () => ({
  get ChartBody(): never {
    throw new Error('chunk-load-failed');
  },
}));

const SERIES = [{ key: 'value', label: 'CPU', tone: 1 as const }];
const DATA = [
  { label: '10:00', value: 12.3 },
  { label: '10:01', value: 13.1 },
];

describe('ChartPanel 图表 chunk 加载失败', () => {
  it('图表区域显示错误态与重试/刷新页面，面板头与数据表仍可用', async () => {
    render(
      <ChartPanel
        title="CPU"
        summary="摘要仍可见"
        data={DATA}
        series={SERIES}
        type="line"
        chartAriaLabel="CPU 图表"
      />,
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('图表加载失败');
    expect(alert).toHaveTextContent('图表组件暂时无法加载，可展开数据表查看数据。');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
    expect(screen.getByText('摘要仍可见')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('chart-data-table'));
    expect(screen.getByRole('table')).toHaveTextContent('CPU');
  });

  it('重试重新挂载 lazy 后仍失败时保留错误态，不崩溃', async () => {
    render(<ChartPanel title="CPU" data={DATA} series={SERIES} type="line" />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('图表加载失败');
    expect(screen.getByTestId('chart-data-table')).toBeInTheDocument();
  });
});
