/*
 * 设置 → 节点测速探测目标面板（01 §3 做 5；T2）：保存/拒绝/恢复默认。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import { makeSettings, makeSettingsResponse } from '../settings-fixtures';
import { SpeedtestTargetPanel } from './speedtest-target-panel';

const apiMocks = vi.hoisted(() => ({ saveSettings: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

const rejection = () =>
  new ApiError({
    status: 422,
    code: 'validation_failed',
    message: '请求参数校验未通过',
    fieldErrors: [
      { path: 'body.speedtestTarget', message: '探测目标必须是可通过出站校验的公网 https 地址' },
    ],
  });

describe('节点测速探测目标面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('默认态：空值显示默认目标，未修改时保存按钮禁用', () => {
    renderWithProviders(<SpeedtestTargetPanel settings={makeSettings()} />);
    expect(
      screen.getByText(/默认（https:\/\/www\.gstatic\.com\/generate_204）/),
    ).toBeInTheDocument();
    expect(screen.getByTestId('action-save-speedtest-target')).toBeDisabled();
    expect(screen.getByTestId('action-reset-speedtest-target')).toBeDisabled();
    expect(screen.getByTestId('field-speedtest-target')).toHaveValue('');
  });

  it('保存：提交 trim 后的值；空输入框表示恢复默认', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(makeSettingsResponse());
    renderWithProviders(<SpeedtestTargetPanel settings={makeSettings()} />);
    await user.type(
      screen.getByTestId('field-speedtest-target'),
      '  https://probe.example.com/204 ',
    );
    await user.click(screen.getByTestId('action-save-speedtest-target'));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({
        speedtestTarget: 'https://probe.example.com/204',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('探测目标保存成功。');
  });
});

describe('节点测速探测目标面板：拒绝与恢复默认', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('被拒：展示后端字段文案，不显示任何地址', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockRejectedValue(rejection());
    renderWithProviders(<SpeedtestTargetPanel settings={makeSettings()} />);
    await user.type(screen.getByTestId('field-speedtest-target'), 'https://192.0.2.1/');
    await user.click(screen.getByTestId('action-save-speedtest-target'));
    expect(
      await screen.findByText(/探测目标必须是可通过出站校验的公网 https 地址/),
    ).toBeInTheDocument();
    expect(screen.queryByText('探测目标保存成功。')).toBeNull();
  });

  it('恢复默认：已有自定义值时清空输入框（保存空串即恢复默认）', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(makeSettingsResponse());
    renderWithProviders(
      <SpeedtestTargetPanel
        settings={makeSettings({ speedtestTarget: 'https://custom.example.com/x' })}
      />,
    );
    const reset = screen.getByTestId('action-reset-speedtest-target');
    await waitFor(() => expect(reset).toBeEnabled());
    await user.click(reset);
    expect(screen.getByTestId('field-speedtest-target')).toHaveValue('');
    await user.click(screen.getByTestId('action-save-speedtest-target'));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({ speedtestTarget: '' }),
    );
  });
});
