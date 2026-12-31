/**
 * 历史对话抽屉搜索（Phase 4 批 5，02-ui §3.2 / §4.4 / §5.5）：
 * 防抖 300ms、搜索中不保留旧结果、空态清除搜索与焦点、错误文案分流、
 * 加载更早追加、关闭重开保留关键词并重取第一页、删除后失效历史查询。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { HistoryDrawer, type HistoryDrawerProps } from './history-drawer';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { conversationList: vi.fn(), conversationDelete: vi.fn() },
  aiWorkbenchConfigApi: {},
}));

const listMock = aiWorkbenchApi.conversationList as unknown as ReturnType<typeof vi.fn>;
const deleteMock = aiWorkbenchApi.conversationDelete as unknown as ReturnType<typeof vi.fn>;

interface ConversationRow {
  id: number;
  title: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  lastMessageAt: number;
}

function row(id: number, title = `对话${id}`): ConversationRow {
  return { id, title, status: 'active', createdAt: 1, updatedAt: 1, lastMessageAt: Date.now() };
}

function page(rows: ConversationRow[], nextCursor: number | null = null) {
  return { data: rows, nextCursor };
}

function renderDrawer(overrides: Partial<HistoryDrawerProps> = {}) {
  const props: HistoryDrawerProps = {
    open: true,
    onOpenChange: vi.fn(),
    currentId: null,
    onSelect: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
  return renderWithProviders(<HistoryDrawer {...props} />);
}

function searchbox(): HTMLInputElement {
  return screen.getByRole('searchbox', { name: '搜索对话' }) as HTMLInputElement;
}

async function typeSearch(value: string): Promise<void> {
  fireEvent.change(searchbox(), { target: { value } });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('历史搜索：防抖与查询', { timeout: 15000 }, () => {
  it('快速输入 300ms 后只发一次搜索请求，空关键词不带 q', async () => {
    listMock.mockResolvedValue(page([]));
    renderDrawer();
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));
    expect(listMock).toHaveBeenLastCalledWith({ limit: 20 });
    await typeSearch('4');
    await typeSearch('40');
    await typeSearch('403');
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(listMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith({ limit: 20, q: '403' }), {
      timeout: 1500,
    });
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it('搜索中首载显示搜索中状态，不保留上一关键词旧结果', async () => {
    let resolveSearch: (value: unknown) => void = () => {};
    listMock.mockImplementation((params: { q?: string }) => {
      if (params.q === '403') {
        return new Promise((resolve) => {
          resolveSearch = resolve;
        });
      }
      return Promise.resolve(page([row(1, '旧对话')]));
    });
    renderDrawer();
    await screen.findByText('旧对话');
    await typeSearch('403');
    const status = await screen.findByTestId('history-search-status');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(within(status).getByText('搜索中…')).toBeInTheDocument();
    expect(screen.queryByTestId('history-item')).not.toBeInTheDocument();
    resolveSearch(page([row(2, '命中 403')]));
    await screen.findByText('命中 403');
    expect(screen.queryByTestId('history-search-status')).not.toBeInTheDocument();
  });

  it('关键词 trim 后为空不发送 q；无关键词空态仍为「还没有对话」', async () => {
    listMock.mockResolvedValue(page([]));
    renderDrawer();
    await screen.findByTestId('history-empty');
    expect(screen.getByText('还没有对话')).toBeInTheDocument();
    await typeSearch('   ');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenLastCalledWith({ limit: 20 });
  });
});

describe('历史搜索：空态、清除与焦点', { timeout: 15000 }, () => {
  it('搜索无结果展示空态与清除搜索；点击清除后回全量、焦点回搜索框', async () => {
    listMock.mockImplementation((params: { q?: string }) =>
      Promise.resolve(params.q === '不存在' ? page([]) : page([row(1, '全部对话')])),
    );
    renderDrawer();
    await screen.findByText('全部对话');
    await typeSearch('不存在');
    const empty = await screen.findByTestId('history-search-empty');
    expect(within(empty).getByText('没有找到相关对话')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('history-search-clear'));
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith({ limit: 20 }));
    await screen.findByText('全部对话');
    expect(screen.queryByTestId('history-search-empty')).not.toBeInTheDocument();
    expect(searchbox()).toHaveFocus();
  });

  it('清除按钮（X）立即清空并重取第一页、焦点回搜索框', async () => {
    listMock.mockImplementation((params: { q?: string }) =>
      Promise.resolve(params.q === '403' ? page([row(2, '命中')]) : page([row(1, '全部')])),
    );
    renderDrawer();
    await screen.findByText('全部');
    await typeSearch('403');
    await screen.findByText('命中');
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith({ limit: 20 }));
    await screen.findByText('全部');
    expect(searchbox()).toHaveValue('');
    expect(searchbox()).toHaveFocus();
  });

  it('关键词变化重置游标（返回已缓存关键词也重取第一页）', async () => {
    listMock.mockImplementation((params: { q?: string; cursor?: number }) => {
      if (params.q === '403') {
        return Promise.resolve(
          params.cursor === 50 ? page([row(3, '403 第二页')]) : page([row(2, '403 第一页')], 50),
        );
      }
      return Promise.resolve(page([row(1, '全部')]));
    });
    renderDrawer();
    await screen.findByText('全部');
    await typeSearch('403');
    await screen.findByText('403 第一页');
    fireEvent.click(screen.getByTestId('history-load-more'));
    await screen.findByText('403 第二页');
    expect(screen.getByText('403 第一页')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    await screen.findByText('全部');
    await typeSearch('403');
    await screen.findByText('403 第一页');
    await waitFor(() => expect(screen.queryByText('403 第二页')).not.toBeInTheDocument());
  });
});

describe('历史搜索：错误文案分流', { timeout: 15000 }, () => {
  it.each([
    [422, '搜索关键词包含不支持的字符', '搜索关键词包含不支持的字符'],
    [429, '请求过于频繁', '搜索太频繁，稍后再试'],
    [500, '服务器错误', '历史对话读取失败'],
  ])('状态码 %i 显示对应文案', async (status, backendMessage, expected) => {
    listMock.mockImplementation((params: { q?: string }) =>
      params.q === 'bad'
        ? Promise.reject(new ApiError({ message: backendMessage, status }))
        : Promise.resolve(page([row(1, '全部')])),
    );
    renderDrawer();
    await screen.findByText('全部');
    await typeSearch('bad');
    const error = await screen.findByTestId('history-error');
    expect(within(error).getByText(expected)).toBeInTheDocument();
  });

  it('错误态重试重新请求', async () => {
    let failed = false;
    listMock.mockImplementation((params: { q?: string }) => {
      if (params.q === 'bad' && !failed) {
        failed = true;
        return Promise.reject(new ApiError({ message: 'fail', status: 500 }));
      }
      return Promise.resolve(page([row(1, params.q === 'bad' ? '重试命中' : '全部')]));
    });
    renderDrawer();
    await screen.findByText('全部');
    await typeSearch('bad');
    const error = await screen.findByTestId('history-error');
    fireEvent.click(within(error).getByRole('button', { name: '重试' }));
    await screen.findByText('重试命中');
  });
});

describe('历史搜索：加载更早与关闭重开', { timeout: 15000 }, () => {
  it('加载更早追加下一页，不替换已加载项；加载中按钮 loading 文字不变', async () => {
    let resolveNext: (value: unknown) => void = () => {};
    listMock.mockImplementation((params: { cursor?: number }) => {
      if (params.cursor === 50) {
        return new Promise((resolve) => {
          resolveNext = resolve;
        });
      }
      return Promise.resolve(page([row(2, '第一页 A'), row(1, '第一页 B')], 50));
    });
    renderDrawer();
    await screen.findByText('第一页 A');
    const loadMore = screen.getByTestId('history-load-more');
    fireEvent.click(loadMore);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith({ limit: 20, cursor: 50 }));
    const loadingButton = screen.getByTestId('history-load-more');
    expect(loadingButton).toHaveAttribute('aria-busy', 'true');
    expect(loadingButton).toHaveTextContent('加载更早');
    resolveNext(page([row(3, '第二页 C')]));
    await screen.findByText('第二页 C');
    expect(screen.getByText('第一页 A')).toBeInTheDocument();
    expect(screen.getByText('第一页 B')).toBeInTheDocument();
  });

  it('关闭重开保留关键词、清空更早页并只重取第一页', async () => {
    listMock.mockImplementation((params: { q?: string; cursor?: number }) => {
      if (params.q === '403') {
        return Promise.resolve(
          params.cursor === 50 ? page([row(3, '命中第二页')]) : page([row(2, '命中第一页')], 50),
        );
      }
      return Promise.resolve(page([]));
    });
    const props: HistoryDrawerProps = {
      open: true,
      onOpenChange: vi.fn(),
      currentId: null,
      onSelect: vi.fn(),
      onDelete: vi.fn(),
    };
    const { rerender } = renderWithProviders(<HistoryDrawer {...props} />);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));
    await typeSearch('403');
    await screen.findByText('命中第一页');
    fireEvent.click(screen.getByTestId('history-load-more'));
    await screen.findByText('命中第二页');
    const callsBeforeClose = listMock.mock.calls.length;

    rerender(<HistoryDrawer {...props} open={false} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    rerender(<HistoryDrawer {...props} open />);
    await screen.findByText('命中第一页');
    expect(searchbox()).toHaveValue('403');
    expect(screen.queryByText('命中第二页')).not.toBeInTheDocument();
    const newCalls = listMock.mock.calls.slice(callsBeforeClose).map((call) => call[0]);
    expect(newCalls).toContainEqual({ limit: 20, q: '403' });
    expect(newCalls).not.toContainEqual({ limit: 20, q: '403', cursor: 50 });
  });
});

describe('历史搜索：删除后失效列表', { timeout: 15000 }, () => {
  it('搜索态删除确认后重新请求当前搜索条件（搜索态与全量态同步）', async () => {
    listMock.mockImplementation((params: { q?: string }) =>
      Promise.resolve(
        params.q === '403'
          ? page([row(1, '命中 403')])
          : page([row(1, '全部 1'), row(2, '全部 2')]),
      ),
    );
    deleteMock.mockResolvedValue(undefined);
    const onDelete = vi.fn(async () => {
      await aiWorkbenchApi.conversationDelete(1);
    });
    renderDrawer({ onDelete });
    await screen.findByText('全部 1');
    await typeSearch('403');
    await screen.findByText('命中 403');
    const callsBeforeDelete = listMock.mock.calls.length;
    fireEvent.click(screen.getByTestId('history-delete'));
    const dialog = await screen.findByTestId('history-delete-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1));
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThan(callsBeforeDelete));
    expect(listMock).toHaveBeenLastCalledWith({ limit: 20, q: '403' });
  });
});
