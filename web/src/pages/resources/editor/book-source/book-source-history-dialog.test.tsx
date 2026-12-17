import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckRunView } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { renderWithProviders } from '@/test/utils';
import { BookSourceHistoryDialog } from './book-source-history-dialog';

const apiMocks = vi.hoisted(() => ({
  bookSourceRuns: vi.fn(),
  exportCheckRun: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function runView(overrides: Partial<CheckRunView> = {}): CheckRunView {
  return {
    id: 'run_1',
    type: 'book-source',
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
      requestCount: 12,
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

function runPage(page: number, total = 120) {
  const item = runView({
    id: `run_${page}`,
    status: page === 1 ? 'finished' : 'failed',
  });
  return runsPayload([item], {
    page,
    pageSize: 50,
    total,
    totalPages: Math.ceil(total / 50),
    hasMore: page * 50 < total,
  });
}

let anchorClick: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:check-run'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  apiMocks.bookSourceRuns.mockResolvedValue(runsPayload([runView()]));
});

function renderDialog(onOpenChange = vi.fn()) {
  return renderWithProviders(<BookSourceHistoryDialog open onOpenChange={onOpenChange} />);
}

describe('书源体检历史 CSV 导出', () => {
  it('按 runId 调用导出接口并触发 blob 下载，默认 pageSize=50', async () => {
    const user = userEvent.setup();
    const blob = new Blob(['hash,status\n']);
    apiMocks.exportCheckRun.mockResolvedValue({ blob, filename: 'book-source-check.csv' });
    renderDialog();

    const button = await screen.findByRole('button', { name: '导出' });
    await user.click(button);

    await waitFor(() => expect(apiMocks.exportCheckRun).toHaveBeenCalledWith('run_1'));
    expect(apiMocks.bookSourceRuns).toHaveBeenCalledWith({ page: 1, pageSize: 50 });
    expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
    expect(anchorClick).toHaveBeenCalledTimes(1);
  });

  it('导出失败时提示错误文案', async () => {
    const user = userEvent.setup();
    apiMocks.exportCheckRun.mockRejectedValue(new Error('导出接口不可用'));
    renderDialog();

    const button = await screen.findByRole('button', { name: '导出' });
    await user.click(button);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('导出失败', '导出接口不可用'));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '导出' })).toBeEnabled();
  });
});

describe('书源体检历史分页与状态', () => {
  it('按服务端分页渲染，翻页请求对应 page 并更新列表与分页控件', async () => {
    const user = userEvent.setup();
    apiMocks.bookSourceRuns.mockImplementation((params: { page?: number } = {}) =>
      Promise.resolve(runPage(params.page ?? 1)),
    );
    renderDialog();
    expect(await screen.findByText('已完成')).toBeInTheDocument();
    const pagination = screen.getByTestId('list-pagination');
    expect(pagination.textContent).toContain('共 120 条 · 第 1/3 页 · 每页 50 条');
    expect(screen.getByTestId('list-pagination-prev')).toBeDisabled();

    await user.click(screen.getByTestId('list-pagination-next'));
    expect(await screen.findByText('失败')).toBeInTheDocument();
    expect(apiMocks.bookSourceRuns).toHaveBeenLastCalledWith({ page: 2, pageSize: 50 });
    expect(screen.getByTestId('list-pagination').textContent).toContain('第 2/3 页');
  });

  it('单页只显示计数行，不渲染翻页按钮；空列表显示暂无体检历史', async () => {
    const first = renderDialog();
    expect(await screen.findByText('全部合集')).toBeInTheDocument();
    expect(screen.getByTestId('list-pagination').textContent).toContain('共 1 条 · 每页 50 条');
    expect(screen.queryByTestId('list-pagination-next')).toBeNull();
    first.unmount();

    apiMocks.bookSourceRuns.mockResolvedValue(runsPayload([]));
    renderDialog();
    expect(await screen.findByText('暂无体检历史')).toBeInTheDocument();
  });

  it('加载失败显示错误并可重试', async () => {
    const user = userEvent.setup();
    apiMocks.bookSourceRuns
      .mockRejectedValueOnce(new Error('历史不可用'))
      .mockResolvedValueOnce(runsPayload([runView()]));
    renderDialog();
    expect(await screen.findByText('历史不可用')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('全部合集')).toBeInTheDocument();
  });
});
