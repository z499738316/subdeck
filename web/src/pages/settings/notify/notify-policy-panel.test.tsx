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

function renderPanel(defaultAggregateDays = 7, defaultDedupe = 10) {
  renderWithProviders(
    <NotifyPolicyPanel
      defaultDedupe={defaultDedupe}
      defaultAggregateDays={defaultAggregateDays}
      defaultResourceCooldown={6}
    />,
  );
}

describe('通知策略 · 去重窗口与固定限制文案', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('去重窗口默认 10 分钟并给出短范围提示', () => {
    renderPanel();
    expect(screen.getByTestId('field-notify-dedupe')).toHaveValue(10);
    expect(screen.getByText('范围 1–60 分钟，默认 10 分钟。')).toBeInTheDocument();
  });

  it('固定限制包含重试分类、去重范围、专用例外且不新增「已」字', () => {
    renderPanel();
    const rules = screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(rules).toContain(
      '测试通知只尝试 1 次（最长 10 秒）；正式通知遇超时或 5xx 重试 2 次（1s/4s），4xx 与配置错误不重试；单次最多 5 次重定向。',
    );
    expect(rules).toContain(
      '去重窗口作用于通用事件，保存后立即生效；按事件与渠道分别计算，窗口内不重复发送，投递失败后仍可再次发送。',
    );
    expect(rules).toContain(
      '专用限制不随此值变化：来源同步失败每资源 24 小时、订阅阈值每订阅 24 小时、AI 聚合批量报错每聚合/模型 30 分钟、节点骤降按冷却小时；服务、主机、证书、到期与资源变更按各自规则。',
    );
    expect(rules).toHaveLength(8);
    for (const rule of rules) expect(rule).not.toContain('已');
  });
});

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

describe('通知策略 · 去重窗口校验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('清空去重窗口提示必填且不提交', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.clear(screen.getByTestId('field-notify-dedupe'));
    await user.click(screen.getByTestId('action-save-notify-policy'));
    expect(await screen.findByText('请输入去重窗口')).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });

  it('0、61、7.5 就地报错且不提交；修改后错误更新', async () => {
    const user = userEvent.setup();
    renderPanel();
    const input = screen.getByTestId('field-notify-dedupe');
    for (const value of ['0', '61', '7.5']) {
      await user.clear(input);
      await user.type(input, value);
      await user.click(screen.getByTestId('action-save-notify-policy'));
      expect(await screen.findByText('去重窗口必须是 1–60 的整数分钟')).toBeInTheDocument();
    }
    await user.clear(input);
    await user.type(input, '20');
    await waitFor(() =>
      expect(screen.queryByText('去重窗口必须是 1–60 的整数分钟')).not.toBeInTheDocument(),
    );
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });
});

describe('通知策略 · 聚合到期提醒校验与保存', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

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
});

describe('通知策略 · 保存加载状态', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('保存中按钮显示「保存中…」并禁用，完成后恢复', async () => {
    const user = userEvent.setup();
    let resolveSave: (value: unknown) => void = () => {};
    apiMocks.saveSettings.mockReturnValue(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    renderPanel();
    await user.click(screen.getByTestId('action-save-notify-policy'));
    const button = screen.getByTestId('action-save-notify-policy');
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('保存中…');

    resolveSave(makeSettingsResponse({ notificationDedupeMinutes: 10 }));
    expect(await screen.findByRole('status')).toHaveTextContent('通知设置保存成功');
    await waitFor(() => expect(button).not.toBeDisabled());
    expect(button).toHaveTextContent('保存通知设置');
  });
});

describe('通知策略 · 服务端错误', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  it('服务端去重字段错误映射到去重输入', async () => {
    const user = userEvent.setup();
    const error = new ApiError({
      message: '请求参数校验未通过',
      status: 422,
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.notificationDedupeMinutes', message: '去重窗口超出范围' }],
    });
    apiMocks.saveSettings.mockRejectedValue(error);
    renderPanel();
    await user.click(screen.getByTestId('action-save-notify-policy'));
    expect(await screen.findByText('去重窗口超出范围')).toBeInTheDocument();
  });

  it('网络错误在按钮上方提示并保留已填值', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockRejectedValue(new Error('网络连接失败'));
    renderPanel();
    const dedupe = screen.getByTestId('field-notify-dedupe');
    await user.clear(dedupe);
    await user.type(dedupe, '20');
    await user.click(screen.getByTestId('action-save-notify-policy'));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络连接失败');
    expect(dedupe).toHaveValue(20);
  });
});
