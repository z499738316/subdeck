import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import type { NotificationChannelView } from '@/lib/contracts/generated';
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
    expect(screen.getByText(/达到 10 个渠道上限/)).toBeInTheDocument();
  });
  it('旧类型行不占用 10 个上限计数，也不阻止新增', async () => {
    const valid = Array.from({ length: 9 }, (_, index) =>
      makeChannel({ id: index + 1, name: `渠道 ${index + 1}` }),
    );
    apiMocks.notificationChannels.mockResolvedValue({
      data: [
        ...valid,
        makeChannel({ id: 99, name: '旧渠道', type: 'legacy', typeLabel: '旧类型（已下线）' }),
      ],
    });
    renderWithProviders(<ChannelPanel />);
    expect(await screen.findByText('9/10')).toBeInTheDocument();
    expect(screen.getByTestId('action-add-channel')).toBeEnabled();
    expect(screen.queryByText('旧渠道')).not.toBeInTheDocument();
    expect(screen.queryByText('旧类型（已下线）')).not.toBeInTheDocument();
  });
});

function expectWebhookStaticFields() {
  for (const testId of [
    'field-channel-url',
    'field-channel-body-format',
    'field-channel-header-name',
    'field-channel-header-value',
    'field-channel-signing-secret',
  ]) {
    expect(screen.getByTestId(testId)).toBeInTheDocument();
  }
}

function expectDefaultEventChecks() {
  expect(
    screen.getByTestId('field-channel-events').querySelectorAll('[role="checkbox"]'),
  ).toHaveLength(20);
  expect(screen.getByTestId('notify-events-hint')).toHaveTextContent(
    '新增的订阅节点骤降、资源内容变更、主机、证书、聚合与备份事件需手动勾选；主机资源告警按主机配置。',
  );
  expect(screen.getByTestId('notify-events-count')).toHaveTextContent('选中 10 / 20');
  for (const name of ['主机离线', '服务证书即将到期', '聚合到期']) {
    expect(screen.getByRole('checkbox', { name })).not.toBeChecked();
  }
}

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
    expectWebhookStaticFields();
    expectDefaultEventChecks();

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

  it('请求体格式下拉含飞书卡片，位于飞书文本与自定义模板之间', async () => {
    renderWithProviders(<ChannelPanel />);
    await userEvent.setup().click(await screen.findByTestId('action-add-channel'));
    const select = screen.getByTestId('field-channel-body-format');
    const options = Array.from(select.querySelectorAll('option'));
    expect(options.map((option) => option.value)).toEqual([
      'standard',
      'feishu',
      'feishu-card',
      'custom',
    ]);
    const cardOption = options.find((option) => option.value === 'feishu-card');
    expect(cardOption?.textContent).toBe('飞书卡片');
    const labels = options.map((option) => option.textContent);
    expect(labels.indexOf('飞书卡片')).toBeGreaterThan(labels.indexOf('飞书文本'));
    expect(labels.indexOf('飞书卡片')).toBeLessThan(labels.indexOf('自定义 JSON 模板'));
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

type User = ReturnType<typeof userEvent.setup>;

function showChannels(channels: NotificationChannelView[]) {
  vi.clearAllMocks();
  apiMocks.notificationChannels.mockResolvedValue({ data: channels });
  renderWithProviders(<ChannelPanel />);
}

async function openEdit(user: User, channel: NotificationChannelView) {
  showChannels([channel]);
  apiMocks.updateNotificationChannel.mockResolvedValue({ data: { channel } });
  await user.click(await screen.findByTestId(`action-edit-channel-${channel.id}`));
}

async function confirmClear(user: User, requestName: string) {
  await user.click(screen.getByRole('button', { name: requestName }));
  const dialog = await screen.findByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: '确认清除' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
}

describe('通知渠道面板 · URL 清除确认', () => {
  it('确认清除后清空占位、禁用草稿测试并提交 clearUrl', async () => {
    const user = userEvent.setup();
    await openEdit(user, makeChannel());
    const urlInput = screen.getByTestId('field-channel-url');
    expect(urlInput).toHaveAttribute(
      'placeholder',
      '当前 https://hooks.example.com/****，留空保持不变',
    );
    await user.click(screen.getByRole('button', { name: '清除保存的Webhook URL' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('清除保存的内容？')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '保存后删除保存的地址；重新填写前该渠道无法发送通知。取消清除可撤回。',
      ),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '确认清除' }));

    expect(urlInput).toHaveValue('');
    expect(urlInput).toHaveAttribute('placeholder', '保存后清除地址；重新填写前无法发送');
    expect(screen.getByRole('button', { name: '取消清除Webhook URL' })).toBeInTheDocument();
    const draftTest = screen.getByTestId('action-test-draft-channel');
    expect(draftTest).toBeDisabled();
    expect(draftTest).toHaveAttribute('title', '未配置地址，无法发送');
    await user.click(screen.getByTestId('action-save-channel'));

    await waitFor(() => expect(apiMocks.updateNotificationChannel).toHaveBeenCalledTimes(1));
    expect(apiMocks.updateNotificationChannel).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ type: 'webhook', name: '运维 Webhook', clearUrl: true }),
    );
    const payload = apiMocks.updateNotificationChannel.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('url');
    expect(payload).not.toHaveProperty('allowPrivate');
    expect(payload).not.toHaveProperty('id');
    expect(Object.keys(payload).sort()).toEqual([
      'bodyFormat',
      'clearUrl',
      'enabled',
      'events',
      'name',
      'type',
    ]);
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('通知渠道保存成功'));
  });
});

describe('通知渠道面板 · URL 清除取消', () => {
  it('确认框默认焦点在取消，Esc 与取消均不产生标记', async () => {
    const user = userEvent.setup();
    await openEdit(user, makeChannel());
    await user.click(screen.getByRole('button', { name: '清除保存的Webhook URL' }));
    let dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '清除保存的Webhook URL' }));
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('field-channel-url')).toHaveAttribute(
      'placeholder',
      '当前 https://hooks.example.com/****，留空保持不变',
    );
    expect(screen.getByRole('button', { name: '清除保存的Webhook URL' })).toBeInTheDocument();
  });

  it('取消清除或重新输入 URL 自动撤回标记，重新输入后提交新地址', async () => {
    const user = userEvent.setup();
    await openEdit(user, makeChannel());
    await confirmClear(user, '清除保存的Webhook URL');
    await user.click(screen.getByRole('button', { name: '取消清除Webhook URL' }));
    expect(screen.getByTestId('field-channel-url')).toHaveAttribute(
      'placeholder',
      '当前 https://hooks.example.com/****，留空保持不变',
    );

    await confirmClear(user, '清除保存的Webhook URL');
    expect(screen.getByTestId('action-test-draft-channel')).toBeDisabled();
    await user.type(screen.getByTestId('field-channel-url'), 'https://hooks.example.com/new');
    expect(screen.getByTestId('action-test-draft-channel')).not.toBeDisabled();
    expect(screen.getByRole('button', { name: '清除保存的Webhook URL' })).toBeInTheDocument();
    await user.click(screen.getByTestId('action-save-channel'));

    await waitFor(() => expect(apiMocks.updateNotificationChannel).toHaveBeenCalledTimes(1));
    const payload = apiMocks.updateNotificationChannel.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ url: 'https://hooks.example.com/new' });
    expect(payload).not.toHaveProperty('clearUrl');
    expect(Object.keys(payload).sort()).toEqual([
      'bodyFormat',
      'enabled',
      'events',
      'name',
      'type',
      'url',
    ]);
  });
});

describe('通知渠道面板 · 缺失地址状态', () => {
  it('行显示警告、无掩码、发送测试禁用；再次编辑不填 URL 被拦截', async () => {
    const user = userEvent.setup();
    const cleared = makeChannel({
      maskedTarget: '',
      sendable: false,
      configAvailable: true,
      meta: {},
    });
    apiMocks.updateNotificationChannel.mockResolvedValue({ data: { channel: cleared } });
    showChannels([cleared]);

    expect(await screen.findByText('未配置地址，无法发送')).toBeInTheDocument();
    const row = screen.getByTestId('channel-row-1');
    expect(within(row).queryByText('https://hooks.example.com/****')).not.toBeInTheDocument();
    const rowTest = screen.getByTestId('action-test-channel-1');
    expect(rowTest).toBeDisabled();
    expect(rowTest).toHaveAttribute('title', '未配置地址，无法发送');
    expect(screen.getByTestId('action-edit-channel-1')).not.toBeDisabled();
    expect(screen.getByTestId('action-delete-channel-1')).not.toBeDisabled();

    await user.click(screen.getByTestId('action-edit-channel-1'));
    await user.click(screen.getByTestId('action-save-channel'));
    expect(await screen.findByText('Webhook URL 不能为空')).toBeInTheDocument();
    expect(apiMocks.updateNotificationChannel).not.toHaveBeenCalled();

    await user.type(screen.getByTestId('field-channel-url'), 'https://hooks.example.com/recover');
    await user.click(screen.getByTestId('action-save-channel'));
    await waitFor(() =>
      expect(apiMocks.updateNotificationChannel).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ url: 'https://hooks.example.com/recover' }),
      ),
    );
  });

  it('旧类型行被过滤：不展示、不占计数、不显示旧类型文案', async () => {
    showChannels([
      makeChannel({
        id: 2,
        name: '旧渠道',
        type: 'legacy',
        typeLabel: '旧类型（已下线）',
        configAvailable: true,
        maskedTarget: '',
        sendable: false,
      }),
    ]);

    expect(await screen.findByText('还没有通知渠道')).toBeInTheDocument();
    expect(screen.queryByText('旧类型（已下线）')).not.toBeInTheDocument();
    expect(screen.queryByText('旧类型已下线，请删除或重建')).not.toBeInTheDocument();
    expect(screen.queryByTestId('channel-row-2')).not.toBeInTheDocument();
    expect(screen.getByText('0/10')).toBeInTheDocument();
    expect(screen.queryByText('未配置地址，无法发送')).not.toBeInTheDocument();
  });
});

describe('通知渠道面板 · 鉴权头名称清除确认', () => {
  const withHeader = (meta: NotificationChannelView['meta']) =>
    makeChannel({ meta: { headerName: 'Authorization', ...meta } });

  it('有头值时描述同时提及名称和头值；取消与 Esc 不标记', async () => {
    const user = userEvent.setup();
    await openEdit(user, withHeader({ hasHeaderValue: true }));
    expect(screen.getByTestId('field-channel-header-name')).toHaveValue('Authorization');
    expect(screen.getByText('留空保持原值；清除点右侧按钮。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清除保存的鉴权头名称' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText('保存后删除保存的鉴权头名称和鉴权头值，无法恢复。取消清除可撤回。'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('field-channel-header-name')).toHaveValue('Authorization');

    await user.click(screen.getByRole('button', { name: '清除保存的鉴权头名称' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('field-channel-header-name')).toHaveValue('Authorization');
  });

  it('原无鉴权头值时描述只提鉴权头名称', async () => {
    const user = userEvent.setup();
    await openEdit(user, withHeader({}));
    await user.click(screen.getByRole('button', { name: '清除保存的鉴权头名称' }));
    const dialog = await screen.findByRole('alertdialog');
    const description = within(dialog).getByText(/保存后删除/);
    expect(description).toHaveTextContent('保存后删除保存的鉴权头名称，无法恢复。取消清除可撤回。');
    expect(description.textContent).not.toContain('鉴权头值');
  });
});

describe('通知渠道面板 · 鉴权头名称清除保存', () => {
  const authChannel = () =>
    makeChannel({ meta: { headerName: 'Authorization', hasHeaderValue: true } });

  it('确认清除后清空名称并禁用头值，保存提交 clearHeaderName', async () => {
    const user = userEvent.setup();
    await openEdit(user, authChannel());
    await confirmClear(user, '清除保存的鉴权头名称');

    const nameInput = screen.getByTestId('field-channel-header-name');
    const valueInput = screen.getByTestId('field-channel-header-value');
    expect(nameInput).toHaveValue('');
    expect(nameInput).toHaveAttribute('placeholder', '保存后清除鉴权头，可重新填写');
    expect(valueInput).toHaveValue('');
    expect(valueInput).toBeDisabled();
    expect(valueInput).toHaveAttribute('placeholder', '随鉴权头名称清除');
    expect(screen.getByText('随鉴权头名称清除', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清除保存的鉴权头值' })).toBeNull();
    expect(screen.getByRole('button', { name: '取消清除鉴权头名称' })).toBeInTheDocument();
    await user.click(screen.getByTestId('action-save-channel'));

    await waitFor(() => expect(apiMocks.updateNotificationChannel).toHaveBeenCalledTimes(1));
    const payload = apiMocks.updateNotificationChannel.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ type: 'webhook', clearHeaderName: true });
    expect(payload).not.toHaveProperty('headerName');
    expect(payload).not.toHaveProperty('headerValue');
    expect(payload).not.toHaveProperty('clearHeaderValue');
    expect(Object.keys(payload).sort()).toEqual([
      'bodyFormat',
      'clearHeaderName',
      'enabled',
      'events',
      'name',
      'type',
    ]);
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('通知渠道保存成功'));
  });

  it('取消清除恢复原名称与头值保存态', async () => {
    const user = userEvent.setup();
    await openEdit(user, authChannel());
    await confirmClear(user, '清除保存的鉴权头名称');
    await user.click(screen.getByRole('button', { name: '取消清除鉴权头名称' }));

    expect(screen.getByTestId('field-channel-header-name')).toHaveValue('Authorization');
    const valueInput = screen.getByTestId('field-channel-header-value');
    expect(valueInput).not.toBeDisabled();
    expect(valueInput).toHaveAttribute('placeholder', '当前 ****，留空保持不变');
    expect(screen.getByRole('button', { name: '清除保存的鉴权头名称' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除保存的鉴权头值' })).toBeInTheDocument();
  });
});

describe('通知渠道面板 · 鉴权头名称重新输入与联动', () => {
  const authChannel = () =>
    makeChannel({ meta: { headerName: 'Authorization', hasHeaderValue: true } });

  it('重新输入新名称自动取消清除并恢复头值字段，保存按新值生效', async () => {
    const user = userEvent.setup();
    await openEdit(user, authChannel());
    await confirmClear(user, '清除保存的鉴权头名称');
    const valueInput = screen.getByTestId('field-channel-header-value');
    expect(valueInput).toBeDisabled();

    await user.type(screen.getByTestId('field-channel-header-name'), 'X-New');
    expect(valueInput).not.toBeDisabled();
    await user.type(valueInput, 'secret');
    expect(screen.getByRole('button', { name: '清除保存的鉴权头名称' })).toBeInTheDocument();
    await user.click(screen.getByTestId('action-save-channel'));

    await waitFor(() => expect(apiMocks.updateNotificationChannel).toHaveBeenCalledTimes(1));
    const payload = apiMocks.updateNotificationChannel.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ headerName: 'X-New', headerValue: 'secret' });
    expect(payload).not.toHaveProperty('clearHeaderName');
    expect(Object.keys(payload).sort()).toEqual([
      'bodyFormat',
      'enabled',
      'events',
      'headerName',
      'headerValue',
      'name',
      'type',
    ]);
  });

  it('清除鉴权头名称时复位头值清除标记', async () => {
    const user = userEvent.setup();
    await openEdit(user, authChannel());
    await confirmClear(user, '清除保存的鉴权头值');
    const valueInput = screen.getByTestId('field-channel-header-value');
    expect(valueInput).toHaveAttribute('placeholder', '保存后清除保存的值，请重新填写');

    await confirmClear(user, '清除保存的鉴权头名称');
    expect(valueInput).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '取消清除鉴权头名称' }));
    expect(valueInput).not.toBeDisabled();
    expect(valueInput).toHaveAttribute('placeholder', '当前 ****，留空保持不变');
    expect(screen.getByRole('button', { name: '清除保存的鉴权头值' })).toBeInTheDocument();
  });
});

describe('通知渠道面板 · 模板清除文案', () => {
  it('模板按钮使用新文案与确认框描述，确认后提交 clearBodyTemplate', async () => {
    const user = userEvent.setup();
    const channel = makeChannel({ meta: { bodyFormat: 'custom', hasBodyTemplate: true } });
    await openEdit(user, channel);
    const clearButton = screen.getByRole('button', { name: '清除保存的请求体模板' });
    expect(clearButton).toHaveTextContent('清除模板…');
    await user.click(clearButton);
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText('保存后删除保存的请求体模板，无法恢复。取消清除可撤回。'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '确认清除' }));
    expect(screen.getByTestId('field-channel-body-template')).toHaveAttribute(
      'placeholder',
      '保存后清除模板，可重新填写',
    );
    expect(screen.getByRole('button', { name: '取消清除请求体模板' })).toHaveTextContent(
      '取消清除',
    );
    await user.click(screen.getByTestId('action-save-channel'));
    await waitFor(() =>
      expect(apiMocks.updateNotificationChannel).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ clearBodyTemplate: true }),
      ),
    );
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
