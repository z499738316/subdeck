import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeChannel } from '../settings-fixtures';
import { ChannelPanel } from './channel-panel';

const apiMocks = vi.hoisted(() => ({
  notificationChannels: vi.fn(),
  createNotificationChannel: vi.fn(),
  updateNotificationChannel: vi.fn(),
  testNotificationDraft: vi.fn(),
  testNotificationChannel: vi.fn(),
  setNotificationChannelEnabled: vi.fn(),
  deleteNotificationChannel: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

describe('通知渠道面板 · 上限与新增', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('满 10 个渠道时禁用新增并说明上限', async () => {
    const items = Array.from({ length: 10 }, (_, index) =>
      makeChannel({ id: index + 1, name: `渠道 ${index + 1}` }),
    );
    apiMocks.notificationChannels.mockResolvedValue({ data: items });
    renderWithProviders(<ChannelPanel />);

    expect(await screen.findByText('10/10')).toBeInTheDocument();
    expect(screen.getByTestId('action-add-channel')).toBeDisabled();
    expect(screen.getByText(/已达到 10 个渠道上限/)).toBeInTheDocument();
  });
});

describe('通知渠道面板 · 新增表单', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('新增 Webhook 渠道展示类型字段、20 类事件与测试请求', async () => {
    const user = userEvent.setup();
    apiMocks.testNotificationDraft.mockResolvedValue({
      data: { ok: true, message: '测试通知已发送' },
    });
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-add-channel'));
    await user.type(screen.getByTestId('field-channel-name'), '监控 Webhook');
    await user.selectOptions(screen.getByTestId('field-channel-type'), 'webhook');
    expect(screen.getByLabelText('启用该渠道')).toHaveAttribute('id', 'channel-enabled');
    expect(screen.queryByLabelText('允许内网 / 本机地址')).toBeNull();
    expect(screen.queryByTestId('field-channel-allow-private')).toBeNull();

    expect(screen.getByTestId('field-channel-url')).toBeInTheDocument();
    expect(screen.getByTestId('field-channel-body-format')).toBeInTheDocument();
    expect(screen.getByTestId('field-channel-header-name')).toBeInTheDocument();
    expect(screen.getByTestId('field-channel-header-value')).toBeInTheDocument();
    expect(screen.getByTestId('field-channel-signing-secret')).toBeInTheDocument();
    expect(
      screen.getByTestId('field-channel-events').querySelectorAll('[role="checkbox"]'),
    ).toHaveLength(20);
    expect(screen.getByTestId('notify-events-hint')).toHaveTextContent(
      '新增的订阅节点骤降、资源内容变更、主机、证书、聚合与备份事件需手动勾选；主机资源告警按主机配置。',
    );
    expect(screen.getByTestId('notify-events-count')).toHaveTextContent('选中 10 / 20');
    expect(screen.getByRole('checkbox', { name: '主机离线' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '服务证书即将到期' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '聚合到期' })).not.toBeChecked();

    await user.type(screen.getByTestId('field-channel-url'), 'https://example.com/hook');
    await user.click(screen.getByTestId('action-test-draft-channel'));
    await waitFor(() =>
      expect(apiMocks.testNotificationDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'webhook',
          name: '监控 Webhook',
          url: 'https://example.com/hook',
        }),
      ),
    );
    expect(apiMocks.testNotificationDraft.mock.calls[0][0]).not.toHaveProperty('allowPrivate');
    expect(await screen.findByText('测试通知已发送')).toBeInTheDocument();
  });
});

describe('通知渠道面板 · 内网地址可保存', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('指向内网/本机的 Webhook 可以保存，payload 不含 allowPrivate', async () => {
    const user = userEvent.setup();
    apiMocks.createNotificationChannel.mockResolvedValue({ data: { channel: makeChannel() } });
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-add-channel'));
    await user.type(screen.getByTestId('field-channel-name'), '本机接收端');
    await user.selectOptions(screen.getByTestId('field-channel-type'), 'webhook');
    await user.type(screen.getByTestId('field-channel-url'), 'http://127.0.0.1:18999/hook');

    await user.click(screen.getByTestId('action-save-channel'));

    await waitFor(() =>
      expect(apiMocks.createNotificationChannel).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'webhook',
          name: '本机接收端',
          url: 'http://127.0.0.1:18999/hook',
        }),
      ),
    );
    expect(apiMocks.createNotificationChannel.mock.calls[0][0]).not.toHaveProperty('allowPrivate');
  });
});

describe('通知渠道面板 · 校验与编辑', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('自定义请求体模板：选择 custom 显示模板并提交', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-add-channel'));
    await user.type(screen.getByTestId('field-channel-name'), '模板 Webhook');
    await user.type(screen.getByTestId('field-channel-url'), 'https://example.com/hook');
    await user.selectOptions(screen.getByTestId('field-channel-body-format'), 'custom');
    const template = '{"text":"{{title}}"}';
    const textarea = screen.getByTestId('field-channel-body-template');
    await user.click(textarea);
    await user.paste(template);
    await user.click(screen.getByTestId('action-save-channel'));

    await waitFor(() =>
      expect(apiMocks.createNotificationChannel).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'webhook',
          bodyFormat: 'custom',
          bodyTemplate: template,
        }),
      ),
    );
  });

  it('缺少必填地址时阻止提交并给出字段错误', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-add-channel'));
    await user.type(screen.getByTestId('field-channel-name'), '飞书群');
    await user.click(screen.getByTestId('action-save-channel'));

    expect(await screen.findByText('Webhook URL 不能为空')).toBeInTheDocument();
    expect(apiMocks.createNotificationChannel).not.toHaveBeenCalled();
  });
});

describe('通知渠道面板 · 新事件默认不勾选', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('does not auto-select new host/cert/aggregate events when editing an existing channel', async () => {
    const user = userEvent.setup();
    apiMocks.notificationChannels.mockResolvedValue({
      data: [makeChannel({ events: ['source_sync_failed', 'tvbox_check_failed'] })],
    });
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-edit-channel-1'));

    const checkboxes = screen
      .getByTestId('field-channel-events')
      .querySelectorAll('[role="checkbox"]');
    expect(checkboxes).toHaveLength(20);
    expect(screen.getByRole('checkbox', { name: '来源同步失败' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'TVBox 体检失败' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'MCP 巡检失败' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '主机离线' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '主机资源告警' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '聚合即将到期' })).not.toBeChecked();
  });
});

describe('通知渠道面板 · 事件布局', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('renders grouped event labels in single-column grids on narrow screens', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-add-channel'));
    const fieldset = screen.getByTestId('field-channel-events');
    expect(fieldset.tagName).toBe('FIELDSET');
    expect(fieldset.querySelector('.grid-cols-1')).not.toBeNull();
    expect(fieldset.querySelector('.md\\:grid-cols-2')).not.toBeNull();
    expect(screen.getByText('来源与订阅')).toBeInTheDocument();
    expect(screen.getByText('AI、MCP 与 TVBox')).toBeInTheDocument();
    expect(screen.getByText('服务、主机与到期')).toBeInTheDocument();
    expect(screen.getByText('MCP 巡检失败')).toBeInTheDocument();
    expect(screen.getByText('主机资源告警')).toBeInTheDocument();
  });
});

describe('通知渠道面板 · 编辑凭据', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('编辑已保存渠道清除凭据需确认，保存提交 clearUrl', async () => {
    const user = userEvent.setup();
    apiMocks.notificationChannels.mockResolvedValue({ data: [makeChannel()] });
    apiMocks.updateNotificationChannel.mockResolvedValue({ data: { channel: makeChannel() } });
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-edit-channel-1'));
    expect(screen.getByTestId('field-channel-url')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清除已保存…' }));

    expect(await screen.findByText('清除已保存的凭据？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '标记为清除' }));
    expect(screen.getByTestId('field-channel-url')).toHaveAttribute(
      'placeholder',
      '保存后将清除已保存值，请重新填写',
    );
    await user.click(screen.getByTestId('action-save-channel'));

    await waitFor(() =>
      expect(apiMocks.updateNotificationChannel).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ type: 'webhook', name: '运维 Webhook', clearUrl: true }),
      ),
    );
    expect(apiMocks.updateNotificationChannel.mock.calls[0][1]).not.toHaveProperty('allowPrivate');
    expect(apiMocks.updateNotificationChannel.mock.calls[0][1]).not.toHaveProperty('id');
  });
});

describe('通知渠道面板 · 编辑写路径', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationChannels.mockResolvedValue({ data: [] });
  });

  it('编辑已保存渠道：草稿测试带 id 作为审计目标，保存不再带 id', async () => {
    const user = userEvent.setup();
    apiMocks.notificationChannels.mockResolvedValue({ data: [makeChannel()] });
    apiMocks.testNotificationDraft.mockResolvedValue({ data: { ok: true } });
    apiMocks.updateNotificationChannel.mockResolvedValue({ data: { channel: makeChannel() } });
    renderWithProviders(<ChannelPanel />);
    await user.click(await screen.findByTestId('action-edit-channel-1'));

    await user.click(screen.getByTestId('action-test-draft-channel'));
    await waitFor(() => expect(apiMocks.testNotificationDraft).toHaveBeenCalledTimes(1));
    expect(apiMocks.testNotificationDraft.mock.calls[0][0]).toMatchObject({ id: 1 });

    await user.click(screen.getByTestId('action-save-channel'));
    await waitFor(() => expect(apiMocks.updateNotificationChannel).toHaveBeenCalledTimes(1));
    expect(apiMocks.updateNotificationChannel.mock.calls[0][0]).toBe(1);
    expect(apiMocks.updateNotificationChannel.mock.calls[0][1]).not.toHaveProperty('id');
  });
});
