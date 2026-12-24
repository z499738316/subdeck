import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SettingsResponse, SettingsView } from '@/lib/contracts/generated';
import { AiSettingsDialog } from './ai-settings-dialog';

const apiMocks = vi.hoisted(() => ({
  saveSettings: vi.fn(),
  testAiSettings: vi.fn(),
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

function renderDialog(initial = settings()) {
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  const view = render(
    <AiSettingsDialog open onOpenChange={onOpenChange} settings={initial} onSaved={onSaved} />,
  );
  const keyInput = view.baseElement.querySelector<HTMLInputElement>('#ai-key-input input');
  if (!keyInput) throw new Error('API Key input not found');
  return { onOpenChange, onSaved, keyInput };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.saveSettings.mockResolvedValue(settingsResponse());
  apiMocks.testAiSettings.mockResolvedValue({
    data: { ok: true, model: 'deepseek-chat', latencyMs: 123 },
  });
});

describe('AI settings save', () => {
  it('never echoes the stored key and saves without sending an empty key', async () => {
    const user = userEvent.setup();
    const { onOpenChange, onSaved, keyInput } = renderDialog();
    expect(screen.queryByDisplayValue('sk-****')).not.toBeInTheDocument();
    expect(keyInput).toHaveValue('');
    expect(screen.getByText('API Key 已设置（不回显）')).toBeInTheDocument();

    const model = screen.getByLabelText('模型');
    await user.clear(model);
    await user.type(model, 'deepseek-reasoner');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(apiMocks.saveSettings).toHaveBeenCalledTimes(1));
    const payload = apiMocks.saveSettings.mock.calls[0][0];
    expect(payload).toMatchObject({
      aiBaseUrl: 'https://api.deepseek.com/v1',
      aiModel: 'deepseek-reasoner',
      aiThinkingOverride: 'none',
      aiThinkingMode: '',
      aiThinkingMinMaxTokens: '',
    });
    expect(payload).not.toHaveProperty('aiApiKey');
    expect(onSaved).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('sends a newly typed key once and clears it after saving', async () => {
    const user = userEvent.setup();
    const { onOpenChange, keyInput } = renderDialog();
    await user.type(keyInput, 'sk-new-secret');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ aiApiKey: 'sk-new-secret' }),
      ),
    );
    await waitFor(() => expect(keyInput).toHaveValue(''));
    expect(screen.queryByDisplayValue('sk-new-secret')).not.toBeInTheDocument();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('saves and tests while keeping the dialog open', async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    await user.click(screen.getByRole('button', { name: '保存并测试' }));
    expect(await screen.findByText(/连接成功 · deepseek-chat · 123 ms/)).toBeInTheDocument();
    expect(apiMocks.testAiSettings).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});

describe('AI settings validation and clear', () => {
  it('rejects an invalid thinking threshold before saving', async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText('thinking 预算阈值'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(
      await screen.findByText('thinking 阈值必须是非负整数，或留空跟随 env'),
    ).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });

  it('clears the key only after the explicit safety checkbox', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(settingsResponse({ aiApiKeySet: false }));
    const { onSaved } = renderDialog();
    await user.click(screen.getByRole('button', { name: '清除 Key' }));
    const confirm = screen.getByRole('button', { name: '清除密钥' });
    expect(confirm).toBeDisabled();
    await user.click(screen.getByRole('checkbox'));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(apiMocks.saveSettings).toHaveBeenCalledWith({ aiApiKey: '' }));
    await waitFor(() =>
      expect(screen.queryByText('API Key 已设置（不回显）')).not.toBeInTheDocument(),
    );
    expect(onSaved).toHaveBeenCalled();
    expect(toastMocks.success).toHaveBeenCalledWith('API Key 已清除');
  });
});

describe('AI settings dirty guard', () => {
  it('asks before discarding edits and can keep editing', async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    await user.type(screen.getByLabelText('模型'), '-draft');
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByText('放弃未保存的修改？')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    await user.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(screen.queryByText('放弃未保存的修改？')).not.toBeInTheDocument();
    expect(screen.getByTestId('dialog-ai-settings')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '取消' }));
    await user.click(await screen.findByRole('button', { name: '放弃' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
