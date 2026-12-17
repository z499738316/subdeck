import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { BookSourcePanelBody } from './book-source-panel-body';
import type { BookSourceOverview } from './types';

function overview(partial: Partial<BookSourceOverview> = {}): BookSourceOverview {
  return {
    summary: {
      collections: 1,
      sourceTotal: 120,
      passed: 100,
      suspect: 10,
      unknown: 5,
      unchecked: 5,
      expired: 1,
      autoEnabled: false,
      lastCheckedAt: '2026-12-01T00:00:00.000Z',
    },
    items: [
      {
        hash: 'hash-1',
        name: '示例书源',
        host: 'example.com',
        status: 'pass',
        statusLabel: '通过',
        probeLevel: 'site',
        checkedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    page: 1,
    pageSize: 20,
    total: 120,
    pageCount: 6,
    collections: [],
    activeRun: null,
    rateLimit: { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' },
    limits: { maxSources: 500 },
    ...partial,
  };
}

function renderBody(onPage = vi.fn(), data = overview()) {
  const props = {
    data,
    status: 'all',
    q: '',
    recheckingHash: null,
    onStatus: vi.fn(),
    onQ: vi.fn(),
    onPage,
    onOpen: vi.fn(),
    onRecheck: vi.fn(),
    onCancel: vi.fn(),
  };
  return { ...renderWithProviders(<BookSourcePanelBody {...props} />), onPage };
}

describe('BookSourcePanelBody 分页', () => {
  it('使用共享 ListPagination（每页 20 条）并在边界禁用按钮', async () => {
    const user = userEvent.setup();
    const { onPage } = renderBody();
    expect(screen.getByTestId('list-pagination').textContent).toContain(
      '共 120 条 · 第 1/6 页 · 每页 20 条',
    );
    expect(screen.getByTestId('list-pagination-prev')).toBeDisabled();
    await user.click(screen.getByTestId('list-pagination-next'));
    expect(onPage).toHaveBeenCalledWith(2);
  });

  it('末页禁用下一页；空结果不渲染翻页控件并显示空态', () => {
    const last = renderBody(vi.fn(), overview({ page: 6 }));
    expect(screen.getByTestId('list-pagination-next')).toBeDisabled();
    last.unmount();

    renderBody(vi.fn(), overview({ items: [], total: 0, pageCount: 1 }));
    expect(screen.getByText('没有符合条件的书源')).toBeInTheDocument();
    expect(screen.queryByTestId('list-pagination')).toBeNull();
  });
});
