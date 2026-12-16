import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ListPagination } from '@/components/common/list-pagination';

describe('ListPagination（共享翻页控件）·基础', () => {
  it('total<=0 返回 null', () => {
    const { container } = renderWithProviders(
      <ListPagination total={0} page={1} pageSize={50} onPageChange={vi.fn()} />,
    );
    expect(container.querySelector('nav')).toBeNull();
  });

  it('单页只显示计数行，不渲染上一页/下一页按钮', () => {
    renderWithProviders(
      <ListPagination
        total={3}
        page={1}
        pageSize={50}
        pageCount={1}
        unit="个"
        onPageChange={vi.fn()}
      />,
    );
    const nav = screen.getByRole('navigation', { name: '分页' });
    expect(nav).toHaveAttribute('data-testid', 'list-pagination');
    expect(nav.textContent).toBe('共 3 个 · 每页 50 个');
    expect(screen.queryByRole('button', { name: '上一页' })).toBeNull();
    expect(screen.queryByRole('button', { name: '下一页' })).toBeNull();
  });
});

describe('ListPagination（共享翻页控件）·多页', () => {
  it('多页显示页码与总数，边界禁用并回调目标页', async () => {
    const user = userEvent.setup();
    const onPageChange = vi.fn();
    const { rerender } = renderWithProviders(
      <ListPagination
        total={1200}
        page={1}
        pageSize={50}
        pageCount={24}
        unit="条"
        onPageChange={onPageChange}
      />,
    );
    const nav = screen.getByTestId('list-pagination');
    expect(nav.textContent).toContain('共 1,200 条 · 第 1/24 页 · 每页 50 条');
    expect(screen.getByTestId('list-pagination-prev')).toBeDisabled();
    expect(screen.getByTestId('list-pagination-next')).toBeEnabled();
    await user.click(screen.getByTestId('list-pagination-next'));
    expect(onPageChange).toHaveBeenCalledWith(2);

    rerender(
      <ListPagination
        total={120}
        page={3}
        pageSize={50}
        pageCount={3}
        unit="个"
        onPageChange={onPageChange}
        testId="custom-pager"
      />,
    );
    expect(screen.getByTestId('custom-pager').textContent).toContain(
      '共 120 个 · 第 3/3 页 · 每页 50 个',
    );
    expect(screen.getByTestId('custom-pager-next')).toBeDisabled();
    await user.click(screen.getByTestId('custom-pager-prev'));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});

describe('ListPagination（共享翻页控件）·缺省计算', () => {
  it('缺少 pageCount 时按 total/pageSize 计算（空集合仍为单页）', () => {
    renderWithProviders(
      <ListPagination total={51} page={1} pageSize={50} unit="个" onPageChange={vi.fn()} />,
    );
    expect(screen.getByTestId('list-pagination').textContent).toContain('第 1/2 页');
  });
});
