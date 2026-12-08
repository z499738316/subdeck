import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Aggregate, RuleFormat } from '@/pages/aggregates/aggregate-types';
import { copyText } from '@/lib/copy';
import { renderWithProviders } from '@/test/utils';
import { AggregateLinkDialog } from './aggregate-link-dialog';
import { DEFAULT_LINK_FORMAT_ID, orderLinkFormats } from './link-format';
import { SubscriptionLinkDialog } from './subscription-link-dialog';
import type { SubscriptionSummary } from './subscription-model';

const apiMocks = vi.hoisted(() => ({
  subscriptionLink: vi.fn(),
  aggregateLink: vi.fn(),
  previewAggregate: vi.fn(),
  aggregate: vi.fn(),
  clearAggregateContentCache: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));

beforeEach(() => {
  apiMocks.aggregate.mockClear();
  apiMocks.aggregateLink.mockReset();
  apiMocks.aggregateLink.mockImplementation(
    async (_id: number, input: { format?: string } = {}) => ({
      data: {
        url: `https://deck.example.com/sub/demo${input.format && input.format !== 'mihomo' ? `?target=${input.format}` : ''}`,
        publicPath: '/sub/demo',
        kind: 'substore',
        format: { id: input.format || 'mihomo', label: input.format || 'mihomo' },
        hasAccessToken: false,
      },
    }),
  );
  apiMocks.aggregate.mockResolvedValue({
    data: { id: 12, contentCache: [], quality: { latest: null, formats: [] } },
  });
  apiMocks.clearAggregateContentCache.mockReset();
});

const FORMAT_NAMES: Array<[string, string, string]> = [
  ['json', 'Plain JSON', '节点对象数组，便于自行处理'],
  ['stash', 'Stash', 'Stash 配置'],
  ['mihomo', 'Clash.Meta (mihomo)', 'Clash.Meta / mihomo 配置'],
  ['surfboard', 'Surfboard', 'Surfboard 配置'],
  ['surge', 'Surge', 'Surge 配置'],
  ['surgemac', 'SurgeMac', 'SurgeMac 配置'],
  ['loon', 'Loon', 'Loon 配置'],
  ['egern', 'Egern', 'Egern 配置'],
  ['shadowrocket', 'Shadowrocket', 'Base64 URI 列表'],
  ['quantumultx', 'QX (Quantumult X)', 'Quantumult X 配置'],
  ['singbox', 'sing-box', 'sing-box 配置'],
  ['v2ray', 'V2Ray', 'Base64 编码的节点 URI 列表'],
  ['uri', 'V2Ray URI', '逐行节点 URI'],
  ['default', '通用订阅', 'Sub-Store 默认输出，通常为 Base64 节点列表'],
];

function formats(): RuleFormat[] {
  return FORMAT_NAMES.map(([id, label, description]) => ({
    id,
    label,
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    aggregate: false,
    description,
  }));
}

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 12,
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
    cachedAt: '2026-11-11T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    stats: { hasAccessToken: false },
    subscriptions: ['节点'],
    publicPath: '/sub/demo',
    ...overrides,
  };
}

const subscription: SubscriptionSummary = {
  id: 'sub-1',
  name: 'sub-a',
  displayName: '主要订阅',
  remark: '',
  source: 'remote',
  host: 'example.com',
  tag: [],
  noCache: false,
  noFlow: false,
  mergeSources: '',
  processCount: 1,
  enabled: true,
  hasAccessToken: false,
  link: null,
};

function renderSubscriptionDialog(overrides: Partial<SubscriptionSummary> = {}) {
  return renderWithProviders(
    <SubscriptionLinkDialog
      open
      onOpenChange={vi.fn()}
      subscription={{ ...subscription, ...overrides }}
      formats={formats()}
    />,
  );
}

describe('link-format 纯函数', () => {
  it('mihomo 置顶且不修改入参', () => {
    const input = formats();
    const ordered = orderLinkFormats(input);
    expect(ordered[0].id).toBe(DEFAULT_LINK_FORMAT_ID);
    expect(ordered).toHaveLength(14);
    expect(ordered.slice(1).map((format) => format.id)).toEqual(
      input.filter((format) => format.id !== DEFAULT_LINK_FORMAT_ID).map((format) => format.id),
    );
    expect(input[0].id).toBe('json');
  });
});

describe('订阅公开链接弹窗：默认与切换', () => {
  it('默认选中 mihomo，生成 /sub/<slug>（无 .yaml）并按选项调用接口', async () => {
    const user = userEvent.setup();
    apiMocks.subscriptionLink.mockResolvedValue({
      data: {
        url: 'https://deck.example.com/sub/sub-hidden',
        hasAccessToken: false,
        format: { id: 'mihomo', label: 'Clash.Meta (mihomo)' },
        link: { id: 1, slug: 'sub-hidden', name: 'sub-hidden', publicPath: '/sub/sub-hidden' },
      },
    });
    renderSubscriptionDialog();
    const select = screen.getByLabelText('输出格式') as HTMLSelectElement;
    expect(select.value).toBe('mihomo');
    expect(screen.getByText('Clash.Meta / mihomo 配置')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '生成链接' }));
    await waitFor(() =>
      expect(apiMocks.subscriptionLink).toHaveBeenCalledWith('sub-1', { target: 'mihomo' }),
    );
    expect(await screen.findByText('https://deck.example.com/sub/sub-hidden')).toBeInTheDocument();
    expect(screen.getByText(/格式 Clash\.Meta \(mihomo\) · 无访问密钥/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('.yaml');
  });

  it('切换到 json 后清空并重新生成 ?target=json', async () => {
    const user = userEvent.setup();
    apiMocks.subscriptionLink
      .mockResolvedValueOnce({
        data: {
          url: 'https://deck.example.com/sub/sub-hidden',
          hasAccessToken: false,
          format: { id: 'mihomo', label: 'Clash.Meta (mihomo)' },
          link: { id: 1, slug: 'sub-hidden', name: 'sub-hidden', publicPath: '/sub/sub-hidden' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          url: 'https://deck.example.com/sub/sub-hidden?target=json',
          hasAccessToken: false,
          format: { id: 'json', label: 'Plain JSON' },
          link: { id: 1, slug: 'sub-hidden', name: 'sub-hidden', publicPath: '/sub/sub-hidden' },
        },
      });
    renderSubscriptionDialog();
    await user.click(screen.getByRole('button', { name: '生成链接' }));
    expect(await screen.findByText('https://deck.example.com/sub/sub-hidden')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('输出格式'), 'json');
    expect(screen.queryByText('https://deck.example.com/sub/sub-hidden')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '生成链接' }));
    await waitFor(() =>
      expect(apiMocks.subscriptionLink).toHaveBeenLastCalledWith('sub-1', { target: 'json' }),
    );
    expect(
      await screen.findByText('https://deck.example.com/sub/sub-hidden?target=json'),
    ).toBeInTheDocument();
  });
});

describe('订阅公开链接弹窗：状态', () => {
  it('停用订阅显示警示并禁用生成；空格式列表提示不渲染选项', () => {
    const { unmount } = renderSubscriptionDialog({ enabled: false });
    expect(screen.getByText('订阅停用')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成链接' })).toBeDisabled();
    unmount();
    renderWithProviders(
      <SubscriptionLinkDialog
        open
        onOpenChange={vi.fn()}
        subscription={subscription}
        formats={[]}
      />,
    );
    expect(screen.getByText('格式列表未加载，请关闭后刷新聚合列表。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成链接' })).toBeDisabled();
  });

  it('生成失败显示中文 Alert 且不含 URL/token', async () => {
    const user = userEvent.setup();
    apiMocks.subscriptionLink.mockRejectedValueOnce(new Error('引擎暂时不可用'));
    renderSubscriptionDialog();
    await user.click(screen.getByRole('button', { name: '生成链接' }));
    expect(await screen.findByText('生成失败')).toBeInTheDocument();
    expect(screen.getByText('引擎暂时不可用')).toBeInTheDocument();
    expect(toastMocks.error).toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('token=');
  });

  it('受保护结果复制前二次确认，确认后以 sensitive 复制完整 URL', async () => {
    const user = userEvent.setup();
    const protectedUrl = 'https://deck.example.com/sub/sub-hidden?token=synthetic';
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    apiMocks.subscriptionLink.mockResolvedValue({
      data: {
        url: protectedUrl,
        hasAccessToken: true,
        format: { id: 'mihomo', label: 'Clash.Meta (mihomo)' },
        link: { id: 1, slug: 'sub-hidden', name: 'sub-hidden', publicPath: '/sub/sub-hidden' },
      },
    });
    renderSubscriptionDialog({ hasAccessToken: true });
    await user.click(screen.getByRole('button', { name: '生成链接' }));
    await user.click(await screen.findByRole('button', { name: '复制订阅链接' }));
    expect(await screen.findByText('复制受保护的链接？')).toBeInTheDocument();
    expect(copyText).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(protectedUrl, { sensitive: true }));
    expect(document.body.textContent).not.toContain('token=synthetic');
  });
});

describe('聚合订阅链接弹窗：默认排序', () => {
  it('mihomo 置顶标默认，14 行复制链接无 .yaml 且格式行带 target', async () => {
    const user = userEvent.setup();
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate()}
        formats={formats()}
      />,
    );
    const text = document.body.textContent || '';
    expect(text.indexOf('Clash.Meta (mihomo)')).toBeLessThan(text.indexOf('Plain JSON'));
    expect(screen.getAllByText('默认')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^复制链接：/ })).toHaveLength(14);
    expect(text).toContain('/sub/demo');
    expect(text).not.toContain('.yaml');

    await user.click(screen.getByRole('button', { name: '复制链接：Clash.Meta (mihomo)' }));
    await waitFor(() => expect(copyText).toHaveBeenCalled());
    const mihomoUrl = String(vi.mocked(copyText).mock.calls.at(-1)?.[0]);
    expect(mihomoUrl).toMatch(/\/sub\/demo$/);

    await user.click(screen.getByRole('button', { name: '复制链接：Plain JSON' }));
    await waitFor(() => expect(vi.mocked(copyText).mock.calls.length).toBeGreaterThanOrEqual(2));
    const jsonUrl = String(vi.mocked(copyText).mock.calls.at(-1)?.[0]);
    expect(jsonUrl).toMatch(/\/sub\/demo\?target=json$/);
  });
});

describe('聚合订阅链接弹窗：内容快照区入口', () => {
  it('订阅聚合打开时取详情并显示内容质量与内容快照区，只发一次详情请求', async () => {
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate()}
        formats={formats()}
      />,
    );
    await waitFor(() => expect(apiMocks.aggregate).toHaveBeenCalledWith(12, expect.anything()));
    expect(await screen.findByText('内容质量')).toBeInTheDocument();
    expect(screen.getByTestId('aggregate-content-quality')).toBeInTheDocument();
    expect(screen.getByText('暂无统计')).toBeInTheDocument();
    expect(await screen.findByText('内容快照')).toBeInTheDocument();
    expect(screen.getByText('暂无内容快照')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^复制链接：/ })).toHaveLength(14);
    expect(screen.getByRole('button', { name: '预览默认输出' })).toBeInTheDocument();
    // 内容质量与内容快照共享同一次聚合详情查询。
    expect(apiMocks.aggregate).toHaveBeenCalledTimes(1);
  });

  it('非订阅聚合不请求详情、不显示内容快照区', async () => {
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate({ kind: 'rules' })}
        formats={formats()}
      />,
    );
    expect(screen.queryByText('内容快照')).toBeNull();
    expect(apiMocks.aggregate).not.toHaveBeenCalled();
  });
});

describe('聚合订阅链接弹窗：停用与失败', () => {
  it('聚合停用显示 Alert 但保留复制；空格式列表提示且隐藏复制', () => {
    const { unmount } = renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate({ enabled: false })}
        formats={formats()}
      />,
    );
    expect(screen.getByText('聚合停用')).toBeInTheDocument();
    expect(screen.getByText('公开链接暂时不可用，启用后恢复。')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^复制链接：/ })).toHaveLength(14);
    unmount();
    renderWithProviders(
      <AggregateLinkDialog open onOpenChange={vi.fn()} aggregate={aggregate()} formats={[]} />,
    );
    expect(screen.getByText('格式列表未加载，请关闭后刷新聚合列表。')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: /^复制链接：/ })).toHaveLength(0);
    expect(screen.queryByRole('button', { name: '预览默认输出' })).toBeNull();
  });

  it('预览失败在按钮下方显示 Alert 且保留中文原因', async () => {
    const user = userEvent.setup();
    apiMocks.previewAggregate.mockRejectedValueOnce(new Error('预览引擎不可用'));
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate()}
        formats={formats()}
      />,
    );
    await user.click(screen.getByRole('button', { name: '预览默认输出' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('预览失败')).toBeInTheDocument();
    expect(within(alert).getByText('预览引擎不可用')).toBeInTheDocument();
  });
});
