import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckRunView } from '@/lib/contracts/generated';
import { renderWithProviders } from '@/test/utils';
import { TvboxHistoryDialog } from './tvbox-dialogs';

const apiMocks = vi.hoisted(() => ({
  tvboxCheckRuns: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

function runView(overrides: Partial<CheckRunView> = {}): CheckRunView {
  return {
    id: 'tvbox_1',
    type: 'tvbox',
    status: 'finished',
    scope: { mode: 'all' },
    createdAt: '2026-12-01T00:00:00.000Z',
    startedAt: '2026-12-01T00:00:00.000Z',
    finishedAt: '2026-12-01T00:01:00.000Z',
    cancelledAt: null,
    progress: { total: 3, checked: 3, remaining: 0, percent: 100 },
    partial: false,
    summary: {
      passed: 2,
      suspect: 1,
      unknown: 0,
      notStarted: 0,
      requestCount: 5,
      durationMs: 1000,
    },
    error: null,
    ...overrides,
  };
}

function runsPayload(
  items: CheckRunView[],
  pagination = { page: 1, pageSize: 50, total: items.length, totalPages: 1, hasMore: false },
) {
  return { data: items, pagination };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.tvboxCheckRuns.mockResolvedValue(runsPayload([runView()]));
});

describe('TVBox 体检历史弹窗·分页', () => {
  it('默认 pageSize=50，按服务端分页翻页并更新列表', async () => {
    const user = userEvent.setup();
    apiMocks.tvboxCheckRuns.mockImplementation((params: { page?: number } = {}) => {
      const page = params.page ?? 1;
      return Promise.resolve(
        runsPayload([runView({ id: `tvbox_${page}` })], {
          page,
          pageSize: 50,
          total: 120,
          totalPages: 3,
          hasMore: page < 3,
        }),
      );
    });
    renderWithProviders(<TvboxHistoryDialog open onOpenChange={vi.fn()} onOpenRun={vi.fn()} />);
    expect(await screen.findByText('tvbox_1')).toBeInTheDocument();
    expect(apiMocks.tvboxCheckRuns).toHaveBeenCalledWith({ page: 1, pageSize: 50 });
    const pagination = screen.getByTestId('list-pagination');
    expect(pagination.textContent).toContain('共 120 条 · 第 1/3 页 · 每页 50 条');
    expect(screen.getByTestId('list-pagination-prev')).toBeDisabled();

    await user.click(screen.getByTestId('list-pagination-next'));
    expect(await screen.findByText('tvbox_2')).toBeInTheDocument();
    expect(apiMocks.tvboxCheckRuns).toHaveBeenLastCalledWith({ page: 2, pageSize: 50 });
    expect(screen.getByTestId('list-pagination').textContent).toContain('第 2/3 页');
  });
});

describe('TVBox 体检历史弹窗·空态与操作', () => {
  it('空列表显示暂无体检历史，失败可重试', async () => {
    apiMocks.tvboxCheckRuns.mockResolvedValueOnce(runsPayload([]));
    const empty = renderWithProviders(
      <TvboxHistoryDialog open onOpenChange={vi.fn()} onOpenRun={vi.fn()} />,
    );
    expect(await screen.findByText('暂无体检历史')).toBeInTheDocument();
    empty.unmount();

    const user = userEvent.setup();
    apiMocks.tvboxCheckRuns
      .mockRejectedValueOnce(new Error('历史不可用'))
      .mockResolvedValueOnce(runsPayload([runView()]));
    renderWithProviders(<TvboxHistoryDialog open onOpenChange={vi.fn()} onOpenRun={vi.fn()} />);
    expect(await screen.findByText('历史不可用')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('tvbox_1')).toBeInTheDocument();
  });

  it('点击条目打开详情并关闭弹窗', async () => {
    const user = userEvent.setup();
    const onOpenRun = vi.fn();
    const onOpenChange = vi.fn();
    renderWithProviders(
      <TvboxHistoryDialog open onOpenChange={onOpenChange} onOpenRun={onOpenRun} />,
    );
    const runId = await screen.findByText('tvbox_1');
    await user.click(runId.closest('button') as HTMLElement);
    await waitFor(() => expect(onOpenRun).toHaveBeenCalledWith('tvbox_1'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
