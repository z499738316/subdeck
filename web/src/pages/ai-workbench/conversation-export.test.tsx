/**
 * 会话导出按钮（Phase 4 批 5，02-ui §3.3 / §4.5 / §5.6）：
 * 可用 / 禁用原因 / loading / 成功 toast + 下载 / 失败文案分流（404、413、422、429、其余）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { toast } from '@/lib/toast';
import type { AiWorkbenchMessageView } from '@/lib/contracts/generated';
import { ConversationExportButton } from './conversation-export';
import { HeaderActions } from './header-actions';
import { HeaderToolbar } from './header-toolbar';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { conversationExport: vi.fn() },
  aiWorkbenchConfigApi: {},
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const exportMock = aiWorkbenchApi.conversationExport as unknown as ReturnType<typeof vi.fn>;
const toastSuccess = toast.success as unknown as ReturnType<typeof vi.fn>;
const toastError = toast.error as unknown as ReturnType<typeof vi.fn>;

const TITLE = '导出前会把链接、密钥样式、内网地址与服务器路径替换为占位';
const NOTE = '正文以纯文本围栏保存，不保留原始排版';

function message(id = 1): AiWorkbenchMessageView {
  return {
    id,
    runId: 1,
    role: 'assistant',
    content: '回答',
    meta: null,
    interrupted: false,
    createdAt: 1,
  };
}

const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const createObjectURL = vi.fn(() => 'blob:conversation');
const revokeObjectURL = vi.fn();
let clickSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    value: createObjectURL,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: revokeObjectURL,
    configurable: true,
    writable: true,
  });
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
  else delete (URL as { createObjectURL?: unknown }).createObjectURL;
  if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
  else delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  vi.clearAllMocks();
});

function renderButton(props: Partial<ComponentProps<typeof ConversationExportButton>> = {}) {
  return renderWithProviders(
    <ConversationExportButton
      conversationId={1}
      messages={[message()]}
      messagesLoading={false}
      {...props}
    />,
  );
}

describe('会话导出按钮：可用与禁用', () => {
  it('可用态：title 逐字、sr-only 清洗说明、aria-label 与可点', async () => {
    exportMock.mockResolvedValue({
      blob: new Blob(['# 对话']),
      filename: 'subdeck-conversation-1-20261230.md',
    });
    renderButton();
    const button = screen.getByTestId('conversation-export');
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('title', TITLE);
    expect(button).toHaveAttribute('aria-label', '导出当前对话');
    const note = screen.getByTestId('conversation-export-note');
    expect(note).toHaveTextContent(NOTE);
    expect(screen.queryByTestId('conversation-export-reason')).not.toBeInTheDocument();
    const noteId = button.getAttribute('aria-describedby');
    expect(noteId).toBe(note.id);
    fireEvent.click(button);
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        '对话导出完成',
        'subdeck-conversation-1-20261230.md',
      ),
    );
    expect(exportMock).toHaveBeenCalledWith(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    const anchor = clickSpy.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('subdeck-conversation-1-20261230.md');
  });

  it('无当前会话：禁用，原因「先打开或新建一段对话」作 title 与说明开头', () => {
    renderButton({ conversationId: null, messages: [] });
    const button = screen.getByTestId('conversation-export');
    expect(button).toBeDisabled();
    expect(button.getAttribute('title')).toMatch(/^先打开或新建一段对话/);
    expect(button.getAttribute('title')).toContain(TITLE);
    const reason = screen.getByTestId('conversation-export-reason');
    expect(reason.textContent).toMatch(/^先打开或新建一段对话/);
    expect(reason).toHaveTextContent(TITLE);
    expect(reason).toHaveTextContent(NOTE);
  });

  it('会话无消息（含读取中）：禁用，原因「对话还没有消息」', () => {
    const { rerender } = renderButton({ messages: [], messagesLoading: false });
    expect(screen.getByTestId('conversation-export')).toBeDisabled();
    expect(screen.getByTestId('conversation-export-reason').textContent).toMatch(/^对话还没有消息/);
    rerender(
      <ConversationExportButton conversationId={1} messages={[message()]} messagesLoading />,
    );
    expect(screen.getByTestId('conversation-export')).toBeDisabled();
    expect(screen.getByTestId('conversation-export-reason').textContent).toMatch(/^对话还没有消息/);
  });

  it('禁用时点击不触发请求', () => {
    renderButton({ conversationId: null, messages: [] });
    fireEvent.click(screen.getByTestId('conversation-export'));
    expect(exportMock).not.toHaveBeenCalled();
  });
});

describe('会话导出按钮：页头与工具条接入', () => {
  const headerProps = {
    pendingCount: 0,
    pendingFailed: false,
    isNewConversation: false,
    conversationId: 1,
    messages: [message()],
    messagesLoading: false,
    onOpenApprovals: vi.fn(),
    onOpenHistory: vi.fn(),
    onOpenRail: vi.fn(),
    onNewConversation: vi.fn(),
  };

  it('页头操作行：历史对话之后、工作台之前（<720 隐藏）', () => {
    renderWithProviders(<HeaderActions {...headerProps} />);
    const buttons = screen.getAllByRole('button');
    const historyIndex = buttons.findIndex((button) => button.dataset.testid === 'open-history');
    const exportIndex = buttons.findIndex(
      (button) => button.dataset.testid === 'conversation-export',
    );
    expect(exportIndex).toBe(historyIndex + 1);
    const exportButton = buttons[exportIndex];
    expect(exportButton.className).toContain('max-md:hidden');
    if (exportIndex + 1 < buttons.length) {
      expect(buttons[exportIndex + 1].dataset.testid).not.toBe('conversation-export');
    }
  });

  it('<720 工具条：历史 · 导出 · 工作台 · 新建对话，四键等分 px-2', () => {
    renderWithProviders(<HeaderToolbar {...headerProps} />);
    const toolbar = screen.getByRole('toolbar', { name: '工作台操作' });
    const buttons = within(toolbar).getAllByRole('button');
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      '历史',
      '导出',
      '工作台',
      '新建对话',
    ]);
    for (const button of buttons) {
      expect(button.className).toContain('h-[44px]');
      expect(button.className).toContain('flex-1');
      expect(button.className).toContain('px-2');
    }
  });
});

describe('会话导出按钮：loading 与失败文案', () => {
  it('导出中 loading「导出中」、aria-busy，完成后恢复', async () => {
    let resolveExport: (value: unknown) => void = () => {};
    exportMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveExport = resolve;
        }),
    );
    renderButton();
    const button = screen.getByTestId('conversation-export');
    fireEvent.click(button);
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    const loadingButton = screen.getByTestId('conversation-export');
    expect(loadingButton).toHaveAttribute('aria-busy', 'true');
    expect(loadingButton).toBeDisabled();
    expect(loadingButton).toHaveTextContent('导出中');
    resolveExport({ blob: new Blob(['x']), filename: 'subdeck-conversation-1-20261230.md' });
    await waitFor(() =>
      expect(screen.getByTestId('conversation-export')).not.toHaveAttribute('aria-busy'),
    );
    expect(screen.getByTestId('conversation-export')).toBeEnabled();
    expect(toastSuccess).toHaveBeenCalledWith('对话导出完成', 'subdeck-conversation-1-20261230.md');
  });

  it.each([
    [404, '会话不存在', undefined, '会话不存在'],
    [413, '会话内容超过导出上限（1 MiB）', undefined, '会话内容超过导出上限（1 MiB）'],
    [422, '导出内容未通过安全检查', undefined, '导出内容未通过安全检查'],
    [429, 'too many', 30, '导出过于频繁，请 30 秒后再试'],
    [429, 'too many', 0, '导出过于频繁，请 60 秒后再试'],
    [500, 'boom', undefined, '导出没有完成，稍后再试'],
  ])('状态码 %i 失败 toast 文案：%s', async (status, backend, retryAfter, expected) => {
    exportMock.mockRejectedValue(
      new ApiError({
        message: backend,
        status,
        retryAfterSeconds: retryAfter,
      }),
    );
    renderButton();
    fireEvent.click(screen.getByTestId('conversation-export'));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expected));
    expect(screen.getByTestId('conversation-export')).toBeEnabled();
  });
});
