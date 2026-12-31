/**
 * 设置页「自动运行」面板文案与字段名（Phase 3 批 3，02-ui §4.8.1 / AC-12）：
 * 面板说明 / 关闭态 / 开启态 / 日上限说明逐字；字段名与保存端点不变；新文案不带「已」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';

vi.mock('@/lib/api/settings', () => ({
  settingsApi: { settings: vi.fn(), saveAutomation: vi.fn(), saveSettings: vi.fn() },
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn(), dismissAll: vi.fn() },
}));

import { settingsApi } from '@/lib/api/settings';
import { toast } from '@/lib/toast';
import { AutomationPanel } from './automation-panel';

const settingsMock = settingsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const toastMock = toast as unknown as Record<string, ReturnType<typeof vi.fn>>;

const PANEL_DESCRIPTION =
  '触发器到点或事件发生时自动发起运行；报表按计划生成并投递，关联事件恢复后自动生成复盘草稿';
const OFF_TEXT =
  '关闭：启用中的触发器不会到点运行，事件也不会触发；报表不会生成和投递，复盘草稿也不会生成';
const ON_TEXT =
  '开启：下一评估周期（30 秒内）生效；在途运行跑完后照常投递；报表与复盘草稿按各自条件生成。看板读数不受此开关影响';
const LIMIT_DESCRIPTION =
  '1–200 的整数，默认 10；达到后当天不再触发并提醒一次。同一个数值也是单个产出每日生成次数的上限';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('自动运行面板文案（Phase 3 批 3）', () => {
  it('关闭态：四段文案逐字、字段名不变、保存日上限调 saveAutomation', async () => {
    settingsMock.settings.mockResolvedValue({
      data: { settings: { aiTriggerSchedulerEnabled: false, aiTriggerDailyRunLimit: 10 } },
    });
    settingsMock.saveAutomation.mockResolvedValue({
      data: { settings: { aiTriggerSchedulerEnabled: false, aiTriggerDailyRunLimit: 25 } },
    });
    renderWithProviders(<AutomationPanel />);
    await screen.findByTestId('automation-enabled');
    const panel = screen.getByTestId('automation-panel');
    expect(panel).toHaveTextContent(PANEL_DESCRIPTION);
    expect(screen.getByText(OFF_TEXT)).toBeInTheDocument();
    expect(screen.getByText(LIMIT_DESCRIPTION)).toBeInTheDocument();
    expect(panel.textContent).not.toContain('已');
    const input = screen.getByTestId('automation-daily-limit') as HTMLInputElement;
    expect(input.value).toBe('10');
    // 4.38.0 遗留清尾（C1）：标签改名「单触发器 / 单产出日上限」；字段与端点不变。
    expect(input).toHaveAttribute('aria-label', '单触发器 / 单产出日上限');
    expect(screen.getByText('单触发器 / 单产出日上限')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('automation-save'));
    await waitFor(() => expect(settingsMock.saveAutomation).toHaveBeenCalledTimes(1));
    expect(settingsMock.saveAutomation.mock.calls[0][0]).toEqual({
      aiTriggerDailyRunLimit: 25,
    });
  });

  it('开启态：状态行逐字、开关切换仍调 saveAutomation 并更新文案', async () => {
    settingsMock.settings.mockResolvedValue({
      data: { settings: { aiTriggerSchedulerEnabled: true, aiTriggerDailyRunLimit: 15 } },
    });
    settingsMock.saveAutomation.mockResolvedValue({
      data: { settings: { aiTriggerSchedulerEnabled: false, aiTriggerDailyRunLimit: 15 } },
    });
    renderWithProviders(<AutomationPanel />);
    const toggle = await screen.findByTestId('automation-enabled');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(ON_TEXT)).toBeInTheDocument();
    expect(screen.getByText(LIMIT_DESCRIPTION)).toBeInTheDocument();
    expect((screen.getByTestId('automation-daily-limit') as HTMLInputElement).value).toBe('15');
    expect(screen.getByTestId('automation-panel').textContent).not.toContain('已');
    fireEvent.click(toggle);
    await waitFor(() => expect(settingsMock.saveAutomation).toHaveBeenCalledTimes(1));
    expect(settingsMock.saveAutomation.mock.calls[0][0]).toEqual({
      aiTriggerSchedulerEnabled: false,
    });
    expect(await screen.findByText(OFF_TEXT)).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith('自动运行关闭');
  });
});

describe('自动运行日上限保存成功反馈（C1）', () => {
  it('保存成功后行内 role=status「日上限保存成功」（非 toast；不带「已」）', async () => {
    settingsMock.settings.mockResolvedValue({
      data: { settings: { aiTriggerSchedulerEnabled: false, aiTriggerDailyRunLimit: 10 } },
    });
    settingsMock.saveAutomation.mockResolvedValue({
      data: { settings: { aiTriggerSchedulerEnabled: false, aiTriggerDailyRunLimit: 25 } },
    });
    renderWithProviders(<AutomationPanel />);
    const input = await screen.findByTestId('automation-daily-limit');
    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('automation-save'));
    await waitFor(() =>
      expect(screen.getByTestId('automation-panel')).toHaveTextContent('日上限保存成功'),
    );
    const status = screen
      .getAllByRole('status')
      .find((node) => node.textContent?.includes('日上限保存成功'));
    expect(status).toBeDefined();
    expect(status?.textContent).not.toContain('已');
    expect(toastMock.success).not.toHaveBeenCalledWith('日上限保存成功');
  });
});
