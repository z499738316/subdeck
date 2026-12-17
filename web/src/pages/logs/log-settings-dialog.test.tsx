import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeSettingsResponse } from './logs-fixtures';
import { LogSettingsDialog } from './log-settings-dialog';

const apiMocks = vi.hoisted(() => ({
  settings: vi.fn(),
  saveSettings: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.settings.mockResolvedValue(makeSettingsResponse('90'));
  apiMocks.saveSettings.mockResolvedValue(makeSettingsResponse('30'));
});

describe('日志设置保存', () => {
  it('读取当前保留期并保存新值后刷新回调', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onSaved = vi.fn();
    renderWithProviders(<LogSettingsDialog open onOpenChange={onOpenChange} onSaved={onSaved} />);

    const input = await screen.findByTestId('field-logRetentionDays');
    expect(input).toHaveValue('90');

    await user.clear(input);
    await user.type(input, '30');
    await user.click(screen.getByTestId('log-settings-save'));

    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({ logRetentionDays: '30' }),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(toastMocks.success).toHaveBeenCalledWith('日志保留期保存成功');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(apiMocks.settings.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('有效范围 7–365；留空 = 默认 90 天。')).toBeInTheDocument();
  });

  it('留空按默认 90 天提交', async () => {
    const user = userEvent.setup();
    renderWithProviders(<LogSettingsDialog open onOpenChange={vi.fn()} />);
    const input = await screen.findByTestId('field-logRetentionDays');
    await user.clear(input);
    await user.click(screen.getByTestId('log-settings-save'));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({ logRetentionDays: '' }),
    );
  });
});

describe('日志设置校验', () => {
  it('拒绝超出 7–365 的值且不提交', async () => {
    const user = userEvent.setup();
    renderWithProviders(<LogSettingsDialog open onOpenChange={vi.fn()} />);
    const input = await screen.findByTestId('field-logRetentionDays');
    await user.clear(input);
    await user.type(input, '500');
    await user.click(screen.getByTestId('log-settings-save'));

    expect(await screen.findByText('保留天数必须在 7–365 天之间。')).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });

  it('拒绝非数字输入', async () => {
    const user = userEvent.setup();
    renderWithProviders(<LogSettingsDialog open onOpenChange={vi.fn()} />);
    const input = await screen.findByTestId('field-logRetentionDays');
    await user.clear(input);
    await user.type(input, '30d');
    await user.click(screen.getByTestId('log-settings-save'));

    expect(
      await screen.findByText('请输入 7–365 的整数，或留空使用默认 90 天。'),
    ).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });
});

describe('日志设置错误处理', () => {
  it('保存失败显示错误并可重试保存', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockRejectedValueOnce(new Error('保存失败，请重试'));
    renderWithProviders(<LogSettingsDialog open onOpenChange={vi.fn()} />);
    const input = await screen.findByTestId('field-logRetentionDays');
    await user.clear(input);
    await user.type(input, '45');
    await user.click(screen.getByTestId('log-settings-save'));

    expect(await screen.findByText('保存失败，请重试')).toBeInTheDocument();
    const retry = screen.getByTestId('log-settings-retry');
    await user.click(retry);

    await waitFor(() => expect(apiMocks.saveSettings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalled());
  });

  it('设置读取失败时展示错误和重试', async () => {
    const user = userEvent.setup();
    apiMocks.settings.mockRejectedValueOnce(new Error('设置接口不可用'));
    renderWithProviders(<LogSettingsDialog open onOpenChange={vi.fn()} />);

    expect(await screen.findByText('无法读取日志设置')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /重试/ }));
    await waitFor(() => expect(apiMocks.settings).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('field-logRetentionDays')).toBeInTheDocument();
  });
});
