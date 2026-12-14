import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { makeSettingsResponse } from '../settings-fixtures';
import { NotifyPolicyPanel } from './notify-policy-panel';

const apiMocks = vi.hoisted(() => ({ saveSettings: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function renderPanel(defaultAggregateDays = 7) {
  renderWithProviders(
    <NotifyPolicyPanel
      defaultDedupe={10}
      defaultAggregateDays={defaultAggregateDays}
      defaultResourceCooldown={6}
    />,
  );
}

describe('通知策略 · 聚合到期提醒', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('默认显示 7 天并说明范围', () => {
    renderPanel();
    expect(screen.getByTestId('field-notify-aggregate-days')).toHaveValue(7);
    expect(screen.getByText('提前提醒天数，范围 1–60 天，默认 7 天。')).toBeInTheDocument();
    expect(screen.getByText(/聚合到期提醒只对启用且带到期时间的聚合/)).toBeInTheDocument();
  });
});

describe('通知策略 · 聚合到期提醒校验与保存', () => {
  it('非法值就近报错且不提交', async () => {
    const user = userEvent.setup();
    renderPanel();
    const input = screen.getByTestId('field-notify-aggregate-days');
    for (const value of ['0', '61', '7.5', '']) {
      await user.clear(input);
      if (value) await user.type(input, value);
      await user.click(screen.getByTestId('action-save-notify-policy'));
      expect(screen.getByRole('alert')).toBeInTheDocument();
    }
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });

  it('合法值保存两个设置并显示「通知设置保存成功」', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(
      makeSettingsResponse({ aggregateExpiryReminderDays: 14, notificationDedupeMinutes: 20 }),
    );
    renderPanel();
    await user.clear(screen.getByTestId('field-notify-dedupe'));
    await user.type(screen.getByTestId('field-notify-dedupe'), '20');
    await user.clear(screen.getByTestId('field-notify-aggregate-days'));
    await user.type(screen.getByTestId('field-notify-aggregate-days'), '14');
    await user.click(screen.getByTestId('action-save-notify-policy'));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({
        notificationDedupeMinutes: 20,
        aggregateExpiryReminderDays: 14,
        resourceChangeCooldownHours: 6,
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('通知设置保存成功');
    expect(toastMocks.success).toHaveBeenCalledWith('通知设置保存成功');
    expect(screen.getByTestId('field-notify-aggregate-days')).toHaveValue(14);
  });

  it('服务端字段错误映射到聚合天数输入', async () => {
    const user = userEvent.setup();
    const error = new ApiError({
      message: '请求参数校验未通过',
      status: 422,
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.aggregateExpiryReminderDays', message: '需要 1–60 的整数' }],
    });
    apiMocks.saveSettings.mockRejectedValue(error);
    renderPanel();
    await user.click(screen.getByTestId('action-save-notify-policy'));
    expect(await screen.findByText('需要 1–60 的整数')).toBeInTheDocument();
  });
});
