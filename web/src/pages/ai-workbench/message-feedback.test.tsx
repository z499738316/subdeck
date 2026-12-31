/**
 * 助手回答反馈控件（Phase 4 批 5，02-ui §3.4 / §4.6 / §5.7）：
 * 显示规则、赞/踩/清除/覆盖/补充原因/提交载荷/取消/失败分流/404 隐藏与焦点回退/回显与缓存。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchMessageView } from '@/lib/contracts/generated';
import { FEEDBACK_REASONS } from '@/lib/ai-workbench-labels';
import { MessageFeedback } from './message-feedback';
import { TimelineMessages } from './timeline-messages';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { messageFeedbackSet: vi.fn(), messageFeedbackClear: vi.fn() },
  aiWorkbenchConfigApi: {},
}));

const setMock = aiWorkbenchApi.messageFeedbackSet as unknown as ReturnType<typeof vi.fn>;
const clearMock = aiWorkbenchApi.messageFeedbackClear as unknown as ReturnType<typeof vi.fn>;

function message(overrides: Partial<AiWorkbenchMessageView> = {}): AiWorkbenchMessageView {
  return {
    id: 5,
    runId: 1,
    role: 'assistant',
    content: '回答正文',
    meta: null,
    interrupted: false,
    createdAt: 1,
    ...overrides,
  };
}

function feedbackMeta(
  rating: 'up' | 'down',
  reasons: string[] = [],
  note = '',
): Record<string, unknown> {
  return { feedback: { rating, reasons, note } };
}

function response(rating: 'up' | 'down', reasons: string[] = [], note = '') {
  return {
    data: {
      messageId: 5,
      conversationId: 1,
      conversationTitle: '对话',
      runId: 1,
      rating,
      reasons,
      note,
      createdAt: 1,
      questionExcerpt: '',
      answerExcerpt: '',
      agent: { id: 1, name: '通用助手' },
      model: 'model',
    },
  };
}

function renderFeedback(msg: AiWorkbenchMessageView = message()) {
  return renderWithProviders(<MessageFeedback message={msg} />);
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('反馈控件：显示规则', () => {
  it('助手消息终态显示且为容器最后一个元素；运行中或 run 为 null 时按规则显示', () => {
    const { rerender } = renderWithProviders(
      <TimelineMessages message={message()} runStatus="completed" />,
    );
    const container = screen.getByTestId('message-assistant');
    const group = screen.getByTestId('message-feedback');
    expect(container.lastElementChild).toBe(group);
    expect(group).toHaveAttribute('role', 'group');
    expect(group).toHaveAttribute('aria-label', '回答反馈');
    rerender(<TimelineMessages message={message()} runStatus="running" />);
    expect(screen.queryByTestId('message-feedback')).not.toBeInTheDocument();
    rerender(<TimelineMessages message={message()} runStatus={null} />);
    expect(screen.getByTestId('message-feedback')).toBeInTheDocument();
  });

  it('澄清与用户消息不显示反馈控件', () => {
    const { rerender } = renderWithProviders(
      <TimelineMessages message={message({ role: 'clarification' })} runStatus="completed" />,
    );
    expect(screen.queryByTestId('message-feedback')).not.toBeInTheDocument();
    rerender(<TimelineMessages message={message({ role: 'user' })} runStatus="completed" />);
    expect(screen.queryByTestId('message-feedback')).not.toBeInTheDocument();
  });
});

describe('反馈控件：赞 / 踩 / 清除 / 覆盖', () => {
  it('无反馈点 👍 → PUT {rating:"up"}；选中态更新', async () => {
    setMock.mockResolvedValue(response('up'));
    renderFeedback();
    const up = screen.getByTestId('message-feedback-up');
    expect(up).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(up);
    await waitFor(() => expect(setMock).toHaveBeenCalledWith(5, { rating: 'up' }));
    await waitFor(() =>
      expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('message-feedback-more')).not.toBeInTheDocument();
    expect(clearMock).not.toHaveBeenCalled();
  });

  it('无反馈点 👎 → PUT {rating:"down"} 且原因区自动展开（7 项顺序固定）', async () => {
    setMock.mockResolvedValue(response('down'));
    renderFeedback();
    fireEvent.click(screen.getByTestId('message-feedback-down'));
    await waitFor(() => expect(setMock).toHaveBeenCalledWith(5, { rating: 'down' }));
    const detail = await screen.findByTestId('message-feedback-detail');
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-expanded', 'true');
    const boxes = [...detail.querySelectorAll('[data-testid^="message-feedback-reason-"]')].map(
      (node) => node.getAttribute('data-testid'),
    );
    expect(boxes).toEqual(
      FEEDBACK_REASONS.map((reason) => `message-feedback-reason-${reason.value}`),
    );
    for (const reason of FEEDBACK_REASONS) {
      expect(within(detail).getByText(reason.label)).toBeInTheDocument();
    }
    const note = screen.getByTestId('message-feedback-note');
    expect(note).toHaveAttribute('maxlength', '500');
    expect(detail).toHaveTextContent('0/500');
  });

  it('踩点 👍 覆盖为赞并收起原因区', async () => {
    setMock.mockResolvedValueOnce(response('up'));
    renderFeedback(message({ meta: feedbackMeta('down', ['unsafe']) }));
    fireEvent.click(screen.getByTestId('message-feedback-more'));
    await screen.findByTestId('message-feedback-detail');
    fireEvent.click(screen.getByTestId('message-feedback-up'));
    await waitFor(() => expect(setMock).toHaveBeenCalledWith(5, { rating: 'up' }));
    await waitFor(() =>
      expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('反馈控件：清除与覆盖', () => {
  it('赞点 👍 → DELETE 清除', async () => {
    clearMock.mockResolvedValue(undefined);
    renderFeedback(message({ meta: feedbackMeta('up') }));
    expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('message-feedback-up'));
    await waitFor(() => expect(clearMock).toHaveBeenCalledWith(5));
    await waitFor(() =>
      expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'false'),
    );
  });

  it('踩点 👎 → DELETE 并收起原因区', async () => {
    clearMock.mockResolvedValue(undefined);
    renderFeedback(message({ meta: feedbackMeta('down', ['inaccurate'], '旧备注') }));
    expect(screen.getByTestId('message-feedback-more')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('message-feedback-more'));
    expect(await screen.findByTestId('message-feedback-detail')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('message-feedback-down'));
    await waitFor(() => expect(clearMock).toHaveBeenCalledWith(5));
    await waitFor(() =>
      expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('message-feedback-more')).not.toBeInTheDocument();
  });

  it('赞点 👎 覆盖为踩并展开', async () => {
    setMock.mockResolvedValueOnce(response('down'));
    renderFeedback(message({ meta: feedbackMeta('up') }));
    fireEvent.click(screen.getByTestId('message-feedback-down'));
    await waitFor(() => expect(setMock).toHaveBeenCalledWith(5, { rating: 'down' }));
    expect(await screen.findByTestId('message-feedback-detail')).toBeInTheDocument();
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('反馈控件：补充原因与提交', () => {
  it('踩且收起时显示补充原因；展开回填已存原因与备注', async () => {
    renderFeedback(message({ meta: feedbackMeta('down', ['inaccurate', 'unsafe'], '旧备注') }));
    expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument();
    const more = screen.getByTestId('message-feedback-more');
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(await screen.findByTestId('message-feedback-detail')).toBeInTheDocument();
    expect(screen.getByTestId('message-feedback-reason-inaccurate')).toHaveAttribute(
      'data-state',
      'checked',
    );
    expect(screen.getByTestId('message-feedback-reason-unsafe')).toHaveAttribute(
      'data-state',
      'checked',
    );
    expect(screen.getByTestId('message-feedback-reason-too_slow')).toHaveAttribute(
      'data-state',
      'unchecked',
    );
    expect(screen.getByTestId('message-feedback-note')).toHaveValue('旧备注');
    expect(screen.getByTestId('message-feedback-detail')).toHaveTextContent('3/500');
    expect(setMock).not.toHaveBeenCalled();
  });

  it('提交 → PUT {rating:"down", reasons, note}；成功收起；备注不过滤字符', async () => {
    setMock.mockResolvedValueOnce(response('down'));
    setMock.mockResolvedValueOnce(response('down', ['inaccurate', 'unsafe'], '备注 <b>'));
    renderFeedback();
    fireEvent.click(screen.getByTestId('message-feedback-down'));
    await screen.findByTestId('message-feedback-detail');
    fireEvent.click(screen.getByTestId('message-feedback-reason-unsafe'));
    fireEvent.click(screen.getByTestId('message-feedback-reason-inaccurate'));
    const note = screen.getByTestId('message-feedback-note');
    fireEvent.change(note, { target: { value: '备注 <b>' } });
    expect(screen.getByTestId('message-feedback-detail')).toHaveTextContent('6/500');
    fireEvent.click(screen.getByTestId('message-feedback-submit'));
    await waitFor(() =>
      expect(setMock).toHaveBeenLastCalledWith(5, {
        rating: 'down',
        reasons: ['inaccurate', 'unsafe'],
        note: '备注 <b>',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('message-feedback-more')).toBeInTheDocument();
  });
});

describe('反馈控件：空备注、取消与焦点回退', () => {
  it('空备注不带 note、未选原因不带 reasons', async () => {
    setMock.mockResolvedValue(response('down'));
    renderFeedback(message({ meta: feedbackMeta('down') }));
    fireEvent.click(screen.getByTestId('message-feedback-more'));
    await screen.findByTestId('message-feedback-detail');
    fireEvent.change(screen.getByTestId('message-feedback-note'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('message-feedback-submit'));
    await waitFor(() => expect(setMock).toHaveBeenCalledWith(5, { rating: 'down' }));
    const payload = setMock.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.hasOwn(payload, 'reasons')).toBe(false);
    expect(Object.hasOwn(payload, 'note')).toBe(false);
  });

  it('取消只收起原因区，不改服务端状态；再次展开回填已保存内容', async () => {
    renderFeedback(message({ meta: feedbackMeta('down', ['inaccurate'], '保存的备注') }));
    fireEvent.click(screen.getByTestId('message-feedback-more'));
    await screen.findByTestId('message-feedback-detail');
    fireEvent.change(screen.getByTestId('message-feedback-note'), {
      target: { value: '未提交草稿' },
    });
    fireEvent.click(screen.getByTestId('message-feedback-reason-unsafe'));
    fireEvent.click(screen.getByTestId('message-feedback-cancel'));
    await waitFor(() =>
      expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument(),
    );
    expect(setMock).not.toHaveBeenCalled();
    expect(clearMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('message-feedback-more'));
    await screen.findByTestId('message-feedback-detail');
    expect(screen.getByTestId('message-feedback-note')).toHaveValue('保存的备注');
    expect(screen.getByTestId('message-feedback-reason-unsafe')).toHaveAttribute(
      'data-state',
      'unchecked',
    );
  });

  it('收起原因区时若焦点在原因区内，焦点回到踩按钮', async () => {
    renderFeedback(message({ meta: feedbackMeta('down') }));
    fireEvent.click(screen.getByTestId('message-feedback-more'));
    await screen.findByTestId('message-feedback-detail');
    const cancel = screen.getByTestId('message-feedback-cancel');
    cancel.focus();
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    await waitFor(() =>
      expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('message-feedback-down')).toHaveFocus();
  });
});

describe('反馈控件：失败与提交中', () => {
  it.each([
    [422, '备注包含不支持的字符', '备注包含不支持的字符'],
    [429, '请求过于频繁', '操作太频繁，稍后再试'],
    [500, '服务器错误', '反馈没有提交，稍后再试'],
  ])('状态码 %i 失败显示对应 alert，且无乐观更新', async (status, backendMessage, expected) => {
    setMock.mockRejectedValue(new ApiError({ message: backendMessage, status }));
    renderFeedback();
    fireEvent.click(screen.getByTestId('message-feedback-down'));
    const alert = await screen.findByTestId('message-feedback-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(expected);
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('message-feedback-detail')).not.toBeInTheDocument();
  });

  it('404 整体隐藏且不显示错误；焦点在控件内时回到 role=log 容器', async () => {
    setMock.mockRejectedValue(new ApiError({ message: '消息不存在', status: 404 }));
    renderWithProviders(
      <>
        <div role="log" tabIndex={-1} data-testid="conversation-log" />
        <MessageFeedback message={message()} />
      </>,
    );
    const down = screen.getByTestId('message-feedback-down');
    down.focus();
    fireEvent.click(down);
    await waitFor(() => expect(screen.queryByTestId('message-feedback')).not.toBeInTheDocument());
    expect(screen.queryByTestId('message-feedback-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('conversation-log')).toHaveFocus();
  });

  it('提交期间忽略重复点击，组 aria-busy、按钮禁用', async () => {
    let resolveSet: (value: unknown) => void = () => {};
    setMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSet = resolve;
        }),
    );
    renderFeedback();
    fireEvent.click(screen.getByTestId('message-feedback-up'));
    await waitFor(() => expect(setMock).toHaveBeenCalledTimes(1));
    const group = screen.getByTestId('message-feedback');
    expect(group).toHaveAttribute('aria-busy', 'true');
    const up = screen.getByTestId('message-feedback-up') as HTMLButtonElement;
    const down = screen.getByTestId('message-feedback-down') as HTMLButtonElement;
    expect(up.disabled).toBe(true);
    expect(down.disabled).toBe(true);
    fireEvent.click(up);
    fireEvent.click(down);
    expect(setMock).toHaveBeenCalledTimes(1);
    resolveSet(response('up'));
    await waitFor(() =>
      expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(screen.getByTestId('message-feedback')).not.toHaveAttribute('aria-busy');
  });
});

describe('反馈控件：回显与缓存同步', () => {
  it('读取 message.meta.feedback 回显已保存状态', () => {
    renderFeedback(message({ meta: feedbackMeta('down', ['irrelevant'], 'x') }));
    expect(screen.getByTestId('message-feedback-down')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('message-feedback-more')).toBeInTheDocument();
  });

  it('成功回填本地状态并同步会话详情缓存 message.meta.feedback', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const msg = message();
    queryClient.setQueryData(['ai-workbench', 'conversation', 1], {
      data: {
        conversation: {
          id: 1,
          title: '对话',
          status: 'active',
          createdAt: 1,
          updatedAt: 1,
          lastMessageAt: 1,
        },
        messages: [msg],
      },
    });
    setMock.mockResolvedValue(response('up'));
    renderWithProviders(<MessageFeedback message={msg} />, { queryClient });
    fireEvent.click(screen.getByTestId('message-feedback-up'));
    await waitFor(() =>
      expect(screen.getByTestId('message-feedback-up')).toHaveAttribute('aria-pressed', 'true'),
    );
    const cached = queryClient.getQueryData<{
      data: { messages: Array<{ meta: Record<string, unknown> | null }> };
    }>(['ai-workbench', 'conversation', 1]);
    expect(cached?.data.messages[0].meta?.feedback).toMatchObject({
      rating: 'up',
      reasons: [],
      note: '',
    });
  });
});
