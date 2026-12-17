import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AggregateKeyView } from '@/lib/contracts/generated';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { renderWithProviders } from '@/test/utils';
import { AggregateKeysPanel } from './aggregate-keys-panel';

const apiMocks = vi.hoisted(() => ({
  aggregates: vi.fn(),
  aggregateKeys: vi.fn(),
  createAggregateKey: vi.fn(),
  updateAggregateKey: vi.fn(),
  setAggregateKeyEnabled: vi.fn(),
  rotateAggregateKey: vi.fn(),
  deleteAggregateKey: vi.fn(),
  copyAggregateKeyLink: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function keyView(overrides: Partial<AggregateKeyView> = {}): AggregateKeyView {
  return {
    id: 1,
    name: '手机',
    remark: '',
    mask: 'sk-…abcd',
    enabled: true,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 0,
    createdAt: '2026-12-01T12:00:00Z',
    quota: null,
    budget: null,
    ...overrides,
  };
}

function keysPayload(keys: AggregateKeyView[]) {
  return {
    data: keys,
    meta: {
      max: 20,
      keyCount: keys.length,
      enabledKeyCount: keys.filter((item) => item.enabled).length,
    },
  };
}

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 33,
    slug: 'demo',
    name: '演示聚合',
    kind: 'substore',
    collection: 'default',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    subscriptions: [],
    publicPath: '/sub/demo',
    hasAccessToken: true,
    keyCount: 1,
    enabledKeyCount: 1,
    stats: {},
    ...overrides,
  } as Aggregate;
}

function renderPanel(overrides: Partial<Aggregate> = {}) {
  return renderWithProviders(<AggregateKeysPanel aggregate={aggregate(overrides)} />);
}

function linkFormats() {
  return [
    {
      id: 'json',
      label: 'Plain JSON',
      ext: 'json',
      contentType: 'application/json; charset=utf-8',
      aggregate: false,
      description: '节点对象数组，便于自行处理',
    },
    {
      id: 'mihomo',
      label: 'Clash.Meta (mihomo)',
      ext: 'yaml',
      contentType: 'text/yaml; charset=utf-8',
      aggregate: false,
      description: 'Clash.Meta / mihomo 配置',
    },
    {
      id: 'singbox',
      label: 'sing-box',
      ext: 'json',
      contentType: 'application/json; charset=utf-8',
      aggregate: false,
      description: 'sing-box 配置',
    },
  ];
}

async function openConfirm(trigger: HTMLElement) {
  fireEvent.click(trigger);
  return screen.findByRole('alertdialog');
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.aggregates.mockResolvedValue({ data: [], meta: { formats: linkFormats() } });
  apiMocks.aggregateKeys.mockResolvedValue(keysPayload([keyView()]));
  apiMocks.createAggregateKey.mockResolvedValue({
    data: { key: keyView({ id: 5, name: '平板' }), secret: 'sk-new-secret-1234567890', url: '' },
  });
  apiMocks.updateAggregateKey.mockResolvedValue({ data: { key: keyView() } });
  apiMocks.setAggregateKeyEnabled.mockResolvedValue({ data: { key: keyView() } });
  apiMocks.rotateAggregateKey.mockResolvedValue({
    data: { key: keyView(), secret: 'sk-rotated-secret-123456', url: '' },
  });
  apiMocks.deleteAggregateKey.mockResolvedValue(undefined);
  apiMocks.copyAggregateKeyLink.mockResolvedValue({
    data: { url: 'https://deck.example.com/sub/demo?token=secret-token' },
  });
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe('访问密钥面板状态', () => {
  it('加载态只显示上限，列表骨架与新建禁用', () => {
    apiMocks.aggregateKeys.mockReturnValue(new Promise(() => undefined));
    renderPanel();
    expect(screen.getByRole('status', { name: '正在加载密钥' })).not.toBeNull();
    expect(screen.getByTestId('keys-meta').textContent).toBe('上限 20');
    expect(screen.getByTestId('keys-create')).toBeDisabled();
    expect(screen.getByTestId('keys-create')).toHaveAttribute('title', '加载密钥后可新建');
  });

  it('有数据时显示统计、旧密钥提示与卡片默认标记', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(
      keysPayload([
        keyView({ id: 1, name: '默认密钥', isLegacy: true }),
        keyView({ id: 2, name: '平板' }),
      ]),
    );
    renderPanel();
    expect(await screen.findByTestId('keys-list')).not.toBeNull();
    expect(screen.getByTestId('keys-meta').textContent).toBe('2 枚 · 启用 2 枚 · 上限 20');
    expect(screen.getByTestId('keys-legacy-hint').textContent).toContain(
      '旧链接继续可用；建议新建并切换后再停用。',
    );
    expect(screen.getAllByText('卡片默认')).toHaveLength(1);
    expect(screen.getByTestId('keys-list').querySelectorAll('li')).toHaveLength(2);
  });

  it.each([
    ['substore', '未配置密钥，公开链接匿名可读', '需要保护时新建密钥。'],
    ['ai', '尚未设置密钥，公开链接不可用', '公开请求返回 404；新建并启用密钥后恢复访问。'],
    ['profile', '未配置密钥，公开链接不可用', '新建密钥后链接恢复。'],
  ] as const)('空态按 %s 区分匿名可读与不可用', async (kind, title, description) => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([]));
    renderPanel({ kind });
    const empty = await screen.findByTestId('keys-empty');
    expect(empty.textContent).toContain(title);
    expect(empty.textContent).toContain(description);
    expect(empty.querySelectorAll('button')).toHaveLength(0);
  });

  it('普通聚合全部停用时顶部提示且每行复制禁用', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([keyView({ enabled: false })]));
    renderPanel();
    const alert = await screen.findByTestId('keys-none-enabled');
    expect(alert.textContent).toContain('没有启用的密钥，公开链接不可用。');
    expect(screen.getByTestId('key-copy-1')).toBeDisabled();
  });
});

describe('访问密钥面板状态 · AI 密钥状态提示', () => {
  it('AI 全部停用且聚合可用时显示 401 警示，复制禁用', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([keyView({ enabled: false })]));
    renderPanel({ kind: 'ai', keyCount: 1, enabledKeyCount: 0 });
    const alert = await screen.findByTestId('keys-none-enabled');
    expect(alert.textContent?.trim()).toBe('全部密钥停用，公开请求将按鉴权失败返回 401。');
    const copy = screen.getByTestId('key-copy-1');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('title', '启用密钥后可复制');
  });

  it('AI 有启用密钥时不显示空态或全停用提示', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([keyView()]));
    renderPanel({ kind: 'ai', keyCount: 1, enabledKeyCount: 1 });
    expect(await screen.findByTestId('keys-list')).not.toBeNull();
    expect(screen.queryByTestId('keys-none-enabled')).toBeNull();
    expect(screen.queryByTestId('keys-empty')).toBeNull();
  });

  it('AI 聚合停用时 404 警示优先，不叠加 401 横幅', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([keyView({ enabled: false })]));
    renderPanel({ kind: 'ai', enabled: false, keyCount: 1, enabledKeyCount: 0 });
    expect(await screen.findByText('聚合停用，公开链接返回 404。')).not.toBeNull();
    expect(await screen.findByTestId('keys-list')).not.toBeNull();
    expect(screen.queryByTestId('keys-none-enabled')).toBeNull();
  });

  it('AI 聚合到期且全部停用时仍显示到期 404 警示', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([keyView({ enabled: false })]));
    renderPanel({
      kind: 'ai',
      expiresAt: '2000-01-01T00:00:00.000Z',
      keyCount: 1,
      enabledKeyCount: 0,
    });
    expect(await screen.findByText('聚合到期，公开链接返回 404。')).not.toBeNull();
    expect(screen.queryByTestId('keys-none-enabled')).toBeNull();
  });

  it('AI 零密钥在聚合停用时仍显示零密钥空态', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([]));
    renderPanel({ kind: 'ai', enabled: false, keyCount: 0, enabledKeyCount: 0 });
    const empty = await screen.findByTestId('keys-empty');
    expect(empty.textContent).toContain('尚未设置密钥，公开链接不可用');
    expect(empty.textContent).toContain('公开请求返回 404；新建并启用密钥后恢复访问。');
    expect(screen.queryByTestId('keys-none-enabled')).toBeNull();
  });
});

describe('访问密钥面板状态 · AI 密钥状态切换', () => {
  it('AI 停用最后一枚启用密钥后切换为 401 警示', async () => {
    apiMocks.aggregateKeys
      .mockResolvedValueOnce(keysPayload([keyView({ enabled: true })]))
      .mockResolvedValue(keysPayload([keyView({ enabled: false })]));
    renderPanel({ kind: 'ai', keyCount: 1, enabledKeyCount: 1 });
    const dialog = await openConfirm(await screen.findByTestId('key-toggle-1'));
    fireEvent.click(within(dialog).getByRole('button', { name: '停用密钥' }));
    expect(await screen.findByTestId('keys-none-enabled')).not.toBeNull();
  });

  it('AI 重新启用密钥后 401 警示消失', async () => {
    apiMocks.aggregateKeys
      .mockResolvedValueOnce(keysPayload([keyView({ enabled: false })]))
      .mockResolvedValue(keysPayload([keyView({ enabled: true })]));
    renderPanel({ kind: 'ai', keyCount: 1, enabledKeyCount: 0 });
    expect(await screen.findByTestId('keys-none-enabled')).not.toBeNull();
    fireEvent.click(screen.getByTestId('key-toggle-1'));
    await waitFor(() => expect(screen.queryByTestId('keys-none-enabled')).toBeNull());
    expect(await screen.findByTestId('keys-list')).not.toBeNull();
  });

  it('AI 删除最后一枚密钥后切换为零密钥空态', async () => {
    apiMocks.aggregateKeys
      .mockResolvedValueOnce(keysPayload([keyView({ enabled: true })]))
      .mockResolvedValue(keysPayload([]));
    renderPanel({ kind: 'ai', keyCount: 1, enabledKeyCount: 1 });
    const dialog = await openConfirm(await screen.findByTestId('key-delete-1'));
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: '删除密钥' }));
    const empty = await screen.findByTestId('keys-empty');
    expect(empty.textContent).toContain('尚未设置密钥，公开链接不可用');
    expect(screen.queryByTestId('keys-none-enabled')).toBeNull();
  });
});

describe('访问密钥面板状态 · 上限', () => {
  it('达到 20 枚上限时新建禁用并显示提示', async () => {
    const keys = Array.from({ length: 20 }, (_, index) =>
      keyView({ id: index + 1, name: `密钥 ${index + 1}` }),
    );
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload(keys));
    renderPanel();
    expect(await screen.findByTestId('keys-limit')).not.toBeNull();
    expect(screen.getByTestId('keys-create')).toBeDisabled();
    expect(screen.getByTestId('keys-create')).toHaveAttribute(
      'title',
      '密钥上限 20 枚，请先删除不用的密钥',
    );
  });
});

describe('访问密钥面板状态 · 错误与停用', () => {
  it('读取失败显示错误与重试', async () => {
    apiMocks.aggregateKeys
      .mockRejectedValueOnce(new Error('读取失败'))
      .mockResolvedValue(keysPayload([keyView()]));
    renderPanel();
    expect(await screen.findByText('读取失败')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.aggregateKeys).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('key-row-1')).not.toBeNull();
  });

  it('聚合停用时提示 404 且行复制禁用', async () => {
    renderPanel({ enabled: false });
    expect(await screen.findByText('聚合停用，公开链接返回 404。')).not.toBeNull();
    expect(await screen.findByTestId('key-copy-1')).toHaveAttribute('title', '启用聚合后可复制');
  });

  it('订阅聚合到期提示占位节点，不再提示 404', async () => {
    renderPanel({ expiresAt: '2000-01-01T00:00:00.000Z' });
    expect(
      await screen.findByText('订阅到期，公开链接返回「当前订阅已到期停止」占位节点。'),
    ).not.toBeNull();
    expect(screen.queryByText('聚合停用，公开链接返回 404。')).toBeNull();
    expect(await screen.findByTestId('key-copy-1')).toHaveAttribute(
      'title',
      '聚合到期，链接不可用',
    );
  });

  it('非订阅聚合到期仍提示 404', async () => {
    renderPanel({ kind: 'rules', expiresAt: '2000-01-01T00:00:00.000Z' });
    expect(await screen.findByText('聚合到期，公开链接返回 404。')).not.toBeNull();
  });
});

describe('访问密钥面板操作', () => {
  it('启用开关直接提交并 toast', async () => {
    apiMocks.aggregateKeys.mockResolvedValue(keysPayload([keyView({ enabled: false })]));
    renderPanel();
    fireEvent.click(await screen.findByTestId('key-toggle-1'));
    await waitFor(() => expect(apiMocks.setAggregateKeyEnabled).toHaveBeenCalledWith(33, 1, true));
    expect(toast.success).toHaveBeenCalledWith('密钥启用');
  });

  it('停用最后一枚启用密钥需确认并显示影响', async () => {
    renderPanel();
    const dialog = await openConfirm(await screen.findByTestId('key-toggle-1'));
    expect(dialog.textContent).toContain('停用密钥「手机」？');
    expect(dialog.textContent).toContain('这是最后一枚启用的密钥；停用后公开链接不可用。');
    fireEvent.click(within(dialog).getByRole('button', { name: '停用密钥' }));
    await waitFor(() => expect(apiMocks.setAggregateKeyEnabled).toHaveBeenCalledWith(33, 1, false));
    expect(toast.success).toHaveBeenCalledWith('密钥停用');
  });

  it('删除最后一枚需勾选确认项', async () => {
    renderPanel();
    const dialog = await openConfirm(await screen.findByTestId('key-delete-1'));
    expect(dialog.textContent).toContain('删除密钥「手机」？');
    expect(dialog.textContent).toContain('删除后公开链接不再鉴权，匿名可读；不可恢复。');
    const confirm = within(dialog).getByRole('button', { name: '删除密钥' });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(apiMocks.deleteAggregateKey).toHaveBeenCalledWith(33, 1));
    expect(toast.success).toHaveBeenCalledWith('删除成功');
  });
});

describe('访问密钥面板操作 · 复制与结果', () => {
  it('非订阅聚合密钥复制仍二次确认后直接复制', async () => {
    renderPanel({ kind: 'ai' });
    const dialog = await openConfirm(await screen.findByTestId('key-copy-1'));
    expect(dialog.textContent).toContain('链接包含访问密钥，请勿公开分享；复制会写入审计。');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(apiMocks.copyAggregateKeyLink).toHaveBeenCalledWith(33, 1, {}));
    expect(screen.queryByTestId('dialog-key-link')).toBeNull();
  });
  it('轮换确认成功后打开一次性结果', async () => {
    renderPanel();
    const dialog = await openConfirm(await screen.findByTestId('key-rotate-1'));
    expect(dialog.textContent).toContain(
      '旧值立即失效，使用该密钥的客户端需要更新；新值只显示一次。',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '轮换密钥' }));
    await waitFor(() => expect(apiMocks.rotateAggregateKey).toHaveBeenCalledWith(33, 1));
    expect(await screen.findByTestId('dialog-key-secret')).not.toBeNull();
    expect(screen.getByRole('heading', { name: '密钥轮换成功' })).not.toBeNull();
    expect(document.body.textContent).not.toContain('sk-rotated-secret-123456');
  });

  it('新建密钥成功后切换到一次性结果', async () => {
    renderPanel();
    await screen.findByTestId('keys-list');
    fireEvent.click(screen.getByTestId('keys-create'));
    const dialog = await screen.findByTestId('dialog-key-create');
    fireEvent.change(within(dialog).getByLabelText(/^名称/), { target: { value: '平板' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建密钥' }));
    await waitFor(() =>
      expect(apiMocks.createAggregateKey).toHaveBeenCalledWith(33, {
        name: '平板',
        remark: '',
        value: undefined,
      }),
    );
    expect(await screen.findByTestId('dialog-key-secret')).not.toBeNull();
    expect(screen.getByRole('heading', { name: '密钥创建成功' })).not.toBeNull();
  });
});

describe('访问密钥面板操作 · AI 限额与刷新', () => {
  it('AI 聚合新建密钥提交限额分区配置', async () => {
    renderPanel({ kind: 'ai' });
    await screen.findByTestId('keys-list');
    fireEvent.click(screen.getByTestId('keys-create'));
    const dialog = await screen.findByTestId('dialog-key-create');
    fireEvent.change(within(dialog).getByLabelText(/^名称/), { target: { value: '平板' } });
    fireEvent.click(within(dialog).getByRole('switch', { name: '启用密钥限额' }));
    fireEvent.change(within(dialog).getByLabelText(/^每日 Token 上限/), {
      target: { value: '1000' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建密钥' }));
    await waitFor(() =>
      expect(apiMocks.createAggregateKey).toHaveBeenCalledWith(
        33,
        expect.objectContaining({
          name: '平板',
          budget: {
            enabled: true,
            dailyTokens: 1000,
            monthlyTokens: null,
            dailyCost: null,
            monthlyCost: null,
            softPercent: 80,
            hardAction: 'reject',
          },
        }),
      ),
    );
  });

  it('刷新按钮重新请求列表', async () => {
    renderPanel();
    await screen.findByTestId('keys-list');
    const calls = apiMocks.aggregateKeys.mock.calls.length;
    fireEvent.click(screen.getByTestId('keys-refresh'));
    await waitFor(() => expect(apiMocks.aggregateKeys.mock.calls.length).toBeGreaterThan(calls));
  });
});

describe('访问密钥面板操作 · 订阅密钥链接类型选择', () => {
  it('订阅聚合复制密钥链接先弹出类型选择，确认后只复制 URL，不渲染到 DOM', async () => {
    renderPanel();
    fireEvent.click(await screen.findByTestId('key-copy-1'));
    const dialog = await screen.findByTestId('dialog-key-link');
    expect(dialog.textContent).toContain('密钥「手机」· 演示聚合');
    expect(dialog.textContent).toContain('链接包含访问密钥');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const select = (await within(dialog).findByLabelText('输出格式')) as HTMLSelectElement;
    expect(select.value).toBe('mihomo');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制链接' }));
    await waitFor(() =>
      expect(apiMocks.copyAggregateKeyLink).toHaveBeenCalledWith(33, 1, { format: 'mihomo' }),
    );
    await waitFor(() =>
      expect(copyText).toHaveBeenCalledWith(
        'https://deck.example.com/sub/demo?token=secret-token',
        { sensitive: true },
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('dialog-key-link')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('复制成功');
    expect(document.body.textContent).not.toContain('secret-token');
  });

  it('切换输出类型与格式选项后按所选参数复制', async () => {
    renderPanel();
    fireEvent.click(await screen.findByTestId('key-copy-1'));
    const dialog = await screen.findByTestId('dialog-key-link');
    const select = await within(dialog).findByLabelText('输出格式');
    expect(within(dialog).getByText('Clash.Meta / mihomo 配置')).not.toBeNull();
    fireEvent.change(select, { target: { value: 'singbox' } });
    expect(within(dialog).getByText('sing-box 配置')).not.toBeNull();
    fireEvent.click(within(dialog).getByLabelText('更易读的 YAML'));
    fireEvent.click(within(dialog).getByRole('button', { name: '复制链接' }));
    await waitFor(() =>
      expect(apiMocks.copyAggregateKeyLink).toHaveBeenCalledWith(33, 1, {
        format: 'singbox',
        prettyYaml: true,
      }),
    );
  });

  it('复制失败时保留弹窗并显示中文原因', async () => {
    apiMocks.copyAggregateKeyLink.mockRejectedValueOnce(new Error('生成链接失败'));
    renderPanel();
    fireEvent.click(await screen.findByTestId('key-copy-1'));
    const dialog = await screen.findByTestId('dialog-key-link');
    await within(dialog).findByLabelText('输出格式');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制链接' }));
    expect(await within(dialog).findByText('生成链接失败')).not.toBeNull();
    expect(screen.getByTestId('dialog-key-link')).not.toBeNull();
    expect(copyText).not.toHaveBeenCalled();
  });
});
