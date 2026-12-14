import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookSourceListResponse, CheckRunView } from '@/lib/contracts/generated';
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

let anchorClick: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:check-run'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  apiMocks.bookSourceRuns.mockResolvedValue({
    data: [runView()],
  } as unknown as BookSourceListResponse);
});

function renderDialog() {
  return renderWithProviders(<BookSourceHistoryDialog open onOpenChange={vi.fn()} />);
}

describe('书源体检历史 CSV 导出', () => {
  it('按 runId 调用导出接口并触发 blob 下载', async () => {
    const user = userEvent.setup();
    const blob = new Blob(['hash,status\n']);
    apiMocks.exportCheckRun.mockResolvedValue({ blob, filename: 'book-source-check.csv' });
    renderDialog();

    const button = await screen.findByRole('button', { name: '导出' });
    await user.click(button);

    await waitFor(() => expect(apiMocks.exportCheckRun).toHaveBeenCalledWith('run_1'));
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
