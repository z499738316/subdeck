import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AiChatResponse, SettingsResponse, SettingsView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import AiAssistantPage from './ai-assistant-page';

const apiMocks = vi.hoisted(() => ({
  settings: vi.fn(),
  saveSettings: vi.fn(),
  testAiSettings: vi.fn(),
  aiChat: vi.fn(),
  createResource: vi.fn(),
  updateResource: vi.fn(),
  resource: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function settings(partial: Partial<SettingsView> = {}): SettingsView {
  return {
    aiBaseUrl: 'https://api.deepseek.com/v1',
    aiModel: 'deepseek-chat',
    aiApiKeySet: true,
    aiApiKeyMask: 'sk-****',
    aiThinkingOverride: 'none',
    aiThinkingMode: '',
    aiThinkingMinMaxTokens: '',
    aiBudgetEnforcement: true,
    logRetentionDays: '30',
    publicBaseUrl: '',
    icpNumber: '',
    policeNumber: '',
    autoEnabled: true,
    intervalHours: 24,
    flowThreshold: 100,
    expireDays: 30,
    bookSourceCheckAutoEnabled: true,
    bookSourceCheckIntervalHours: 24,
    notificationDedupeMinutes: 10,
    aggregateExpiryReminderDays: 7,
    resourceChangeCooldownHours: 6,
    versionRetentionCount: 50,
    versionRetentionDays: 180,
    speedtestTarget: '',
    ...partial,
  };
}

function settingsResponse(partial: Partial<SettingsView> = {}): SettingsResponse {
  return {
    data: {
      settings: settings(partial),
      publicBase: {
        baseUrl: 'https://deck.example.com',
        urlSource: 'configured',
        publicUrlAvailable: true,
        warning: null,
        configuredInvalid: false,
      },
    },
  };
}

function chatResult(partial: Partial<AiChatResponse> = {}): AiChatResponse {
  return {
    reply: '好的，我来处理。',
    proposal: null,
    newResource: null,
    actions: [],
    steps: [],
    model: 'deepseek-chat',
    usage: {},
    ...partial,
  };
}

async function ready() {
  await screen.findByText('已配置');
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  apiMocks.settings.mockResolvedValue(settingsResponse());
  apiMocks.saveSettings.mockResolvedValue(settingsResponse());
  apiMocks.testAiSettings.mockResolvedValue({
    data: { ok: true, model: 'deepseek-chat', latencyMs: 1 },
  });
  apiMocks.aiChat.mockResolvedValue(chatResult());
});

describe('AI assistant task selection', () => {
  it('switches tasks and reveals the target type for generate_source', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    expect(screen.getAllByTestId('ai-task-chat')[0]).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getAllByTestId('ai-task-diagnose')[0]);
    expect(screen.getAllByTestId('ai-task-diagnose')[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/当前预算：10 轮 \/ 20 工具/)).toBeInTheDocument();

    await user.click(screen.getAllByTestId('ai-task-generate_source')[0]);
    expect(screen.getAllByTestId('ai-task-generate_source')[0]).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await screen.findByTestId('ai-desired-kind')).toBeInTheDocument();
  });

  it('sends the currently selected task in the chat request', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    await user.click(screen.getAllByTestId('ai-task-diagnose')[0]);
    await user.type(screen.getByLabelText('给 AI 发送消息'), '诊断一下');
    await user.click(screen.getByTestId('action-send-ai'));
    await waitFor(() => expect(apiMocks.aiChat).toHaveBeenCalledTimes(1));
    expect(apiMocks.aiChat.mock.calls[0][0]).toMatchObject({ task: 'diagnose' });
    expect(await screen.findByText('好的，我来处理。')).toBeInTheDocument();
  });
});

describe('AI assistant suggestions', () => {
  it('fills the composer without sending, then sends the filled text', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    const suggestion = '看看我有哪些资源和聚合';
    await user.click(screen.getAllByRole('button', { name: suggestion })[0]);
    const input = screen.getByLabelText('给 AI 发送消息');
    expect(input).toHaveValue(suggestion);
    expect(apiMocks.aiChat).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('action-send-ai'));
    await waitFor(() => expect(apiMocks.aiChat).toHaveBeenCalledTimes(1));
    expect(apiMocks.aiChat.mock.calls[0][0]).toMatchObject({
      task: 'chat',
      messages: [{ role: 'user', content: suggestion }],
    });
    expect(apiMocks.aiChat.mock.calls[0][0].desiredKind).toBeUndefined();
    expect(await screen.findByText('好的，我来处理。')).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue(''));
    expect(screen.queryByRole('button', { name: suggestion })).not.toBeInTheDocument();
  });
});

describe('AI assistant stop', () => {
  it('turns send into stop and aborts the request', async () => {
    const user = userEvent.setup();
    apiMocks.aiChat.mockImplementation(
      (_payload: unknown, signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const error = new Error('Aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );
    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    await user.type(screen.getByLabelText('给 AI 发送消息'), '帮我看看');
    await user.click(screen.getByTestId('action-send-ai'));
    expect(await screen.findByTestId('action-stop-ai')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-stop-ai'));
    await waitFor(() => expect(screen.queryByTestId('action-stop-ai')).not.toBeInTheDocument());
    expect(toastMocks.info).toHaveBeenCalledWith('已停止生成');
    expect(screen.queryByText('请求失败')).not.toBeInTheDocument();
  });

  it('treats ApiError code=aborted as user cancel without a failed message', async () => {
    const user = userEvent.setup();
    apiMocks.aiChat.mockImplementation(
      (_payload: unknown, signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new ApiError({ message: '请求已取消', status: 0, code: 'aborted' }));
          });
        }),
    );
    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    await user.type(screen.getByLabelText('给 AI 发送消息'), '慢一点');
    await user.click(screen.getByTestId('action-send-ai'));
    expect(await screen.findByTestId('action-stop-ai')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-stop-ai'));
    await waitFor(() => expect(screen.queryByTestId('action-stop-ai')).not.toBeInTheDocument());
    expect(toastMocks.info).toHaveBeenCalledWith('已停止生成');
    expect(screen.queryByText('请求失败')).not.toBeInTheDocument();
    expect(screen.getByTestId('ai-message-user')).toBeInTheDocument();
  });
});

describe('AI assistant retry', () => {
  it('appends a failed message and retries the last user message', async () => {
    const user = userEvent.setup();
    apiMocks.aiChat
      .mockRejectedValueOnce(new ApiError({ message: '上游超时', status: 504 }))
      .mockResolvedValueOnce(chatResult({ reply: '重试成功' }));
    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    await user.type(screen.getByLabelText('给 AI 发送消息'), '诊断一下');
    await user.click(screen.getByTestId('action-send-ai'));
    expect(await screen.findByText('请求失败')).toBeInTheDocument();
    expect(screen.getByText(/任务超时，已完成部分见上方时间线/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('重试成功')).toBeInTheDocument();
    expect(apiMocks.aiChat).toHaveBeenCalledTimes(2);
    const retryPayload = apiMocks.aiChat.mock.calls[1][0] as {
      messages: { role: string; content: string }[];
    };
    expect(retryPayload.messages).toEqual([{ role: 'user', content: '诊断一下' }]);
    expect(screen.getAllByTestId('ai-message-user')).toHaveLength(1);
  });
});

describe('AI assistant unconfigured state', () => {
  it('disables the composer and opens AI settings from the empty state', async () => {
    const user = userEvent.setup();
    apiMocks.settings.mockResolvedValue(settingsResponse({ aiApiKeySet: false }));
    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    expect(await screen.findByText('未配置')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'AI 尚未配置' })).toBeInTheDocument();
    expect(screen.getByLabelText('给 AI 发送消息')).toBeDisabled();
    expect(screen.getByTestId('action-send-ai')).toBeDisabled();

    await user.click(screen.getAllByRole('button', { name: 'AI 设置' })[0]);
    expect(await screen.findByTestId('dialog-ai-settings')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'AI 设置' })).toBeInTheDocument();
  });
});

describe('AI assistant history and clearing', () => {
  it('keeps history in memory only and clears it after confirmation', async () => {
    const user = userEvent.setup();
    const first = renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    await user.type(screen.getByLabelText('给 AI 发送消息'), '只存在内存里');
    await user.click(screen.getByTestId('action-send-ai'));
    expect(await screen.findByText('好的，我来处理。')).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    first.unmount();

    renderWithProviders(<AiAssistantPage />, { route: '/ai' });
    await ready();
    expect(screen.queryByText('只存在内存里')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('给 AI 发送消息'), '再问一次');
    await user.click(screen.getByTestId('action-send-ai'));
    expect(await screen.findByText('好的，我来处理。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清空对话' }));
    expect(await screen.findByText(/清空后 AI 将无法看到之前的讨论记录/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清空' }));
    expect(await screen.findByText('描述你需要的配置')).toBeInTheDocument();
    expect(screen.queryByText('再问一次')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清空对话' })).toBeDisabled();
  });
});
