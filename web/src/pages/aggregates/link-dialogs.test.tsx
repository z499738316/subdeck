import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Aggregate, RuleFormat } from '@/pages/aggregates/aggregate-types';
import type { RuleFormatPreviewResponse } from '@/lib/contracts/generated';
import type * as EditorUtils from '@/pages/resources/editor/editor-utils';
import type * as QrModule from '@/lib/qr';
import { copyText } from '@/lib/copy';
import { renderWithProviders } from '@/test/utils';
import { AggregateLinkDialog } from './aggregate-link-dialog';
import { AggregateLinkQrButton } from './aggregate-link-qr-button';
import { DEFAULT_LINK_FORMAT_ID, orderLinkFormats } from './link-format';
import { SubscriptionLinkDialog } from './subscription-link-dialog';
import type { SubscriptionSummary } from './subscription-model';
import {
  emptyRuleFormatDescription,
  formatSkippedEntry,
  normalizeAdguardStrategy,
  safeDownloadBaseName,
  skippedPanelTitle,
} from '@/pages/resources/rule-format-preview-model';

const apiMocks = vi.hoisted(() => ({
  subscriptionLink: vi.fn(),
  aggregateLink: vi.fn(),
  previewAggregate: vi.fn(),
  aggregate: vi.fn(),
  clearAggregateContentCache: vi.fn(),
  ruleFormatPreview: vi.fn(),
  speedtestView: vi.fn().mockResolvedValue({
    data: {
      status: { running: false, jobId: null, done: 0, total: 0, startedAt: null },
      lastRunSeq: 0,
      lastMeasuredAt: null,
      nodes: [],
    },
  }),
}));
const downloadMocks = vi.hoisted(() => ({ downloadText: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));
const qrMocks = vi.hoisted(() => ({ inputs: [] as string[] }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/qr', async (importOriginal) => {
  const actual = await importOriginal<typeof QrModule>();
  return {
    ...actual,
    encodeQr: (text: string) => {
      qrMocks.inputs.push(text);
      return actual.encodeQr(text);
    },
  };
});
vi.mock('@/pages/resources/editor/editor-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof EditorUtils>();
  return { ...actual, downloadText: downloadMocks.downloadText };
});
vi.mock('@/components/common/lazy-code-editor', () => ({
  LazyCodeEditor: ({
    value,
    language,
    ariaLabel,
    height,
  }: {
    value: string;
    language?: string;
    ariaLabel?: string;
    height?: number | string;
  }) => (
    <pre
      data-testid="code-preview"
      data-language={language}
      data-height={height}
      aria-label={ariaLabel}
    >
      {value}
    </pre>
  ),
}));

type RulePreviewInput = {
  aggregateId?: number;
  resourceId?: number;
  format?: string;
  strategy?: string;
};
type RulePreviewData = RuleFormatPreviewResponse['data'];

function makeRulePreviewData(
  input: RulePreviewInput,
  overrides: Partial<RulePreviewData> = {},
): RulePreviewData {
  const format = input.format || 'adguard';
  const strategy = input.strategy;
  const content =
    format === 'adguard'
      ? `! 策略：${strategy || 'REJECT'}\n||example.com^`
      : format === 'quantumultx'
        ? 'host-suffix,example.com'
        : `# ${format} 内容`;
  return {
    format,
    contentType: 'text/plain; charset=utf-8',
    content,
    stats: { format, converted: 2, skipped: 0, total: 2, strategy },
    skipped: [],
    ...overrides,
  };
}

beforeEach(() => {
  apiMocks.ruleFormatPreview.mockReset();
  apiMocks.ruleFormatPreview.mockImplementation(async (input: RulePreviewInput) => ({
    data: makeRulePreviewData(input),
  }));
  downloadMocks.downloadText.mockReset();
  downloadMocks.downloadText.mockReturnValue(true);
  toastMocks.success.mockClear();
  toastMocks.error.mockClear();
  toastMocks.warn.mockClear();
  toastMocks.info.mockClear();
  vi.mocked(copyText).mockReset();
  apiMocks.aggregate.mockClear();
  apiMocks.aggregateLink.mockReset();
  apiMocks.aggregateLink.mockImplementation(
    async (_id: number, input: { format?: string; full?: string } = {}) => {
      if (input.full) {
        return {
          data: {
            url: `https://deck.example.com/sub/demo?full=1&target=${input.full}`,
            publicPath: '/sub/demo',
            kind: 'substore',
            format: { id: input.full, label: input.full },
            hasAccessToken: false,
          },
        };
      }
      return {
        data: {
          url: `https://deck.example.com/sub/demo${input.format && input.format !== 'mihomo' ? `?target=${input.format}` : ''}`,
          publicPath: '/sub/demo',
          kind: 'substore',
          format: { id: input.format || 'mihomo', label: input.format || 'mihomo' },
          hasAccessToken: false,
        },
      };
    },
  );
  apiMocks.aggregate.mockResolvedValue({
    data: { id: 12, contentCache: [], quality: { latest: null, formats: [] } },
  });
  apiMocks.clearAggregateContentCache.mockReset();
  qrMocks.inputs.length = 0;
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

function renderRulesDialog(
  overrides: Partial<Aggregate> = {},
  onOpenChange: (open: boolean) => void = vi.fn(),
) {
  return renderWithProviders(
    <AggregateLinkDialog
      open
      onOpenChange={onOpenChange}
      aggregate={aggregate({ kind: 'rules', publicPath: '/rules/proxy/demo', ...overrides })}
      formats={formats()}
    />,
  );
}

describe('规则预览纯函数：策略与文件名', () => {
  it('策略归一覆盖空白、旧哨兵、控制字符与长度', () => {
    expect(normalizeAdguardStrategy('')).toBe('REJECT');
    expect(normalizeAdguardStrategy('   ')).toBe('REJECT');
    expect(normalizeAdguardStrategy(' merge ')).toBe('REJECT');
    expect(normalizeAdguardStrategy('Dedupe')).toBe('REJECT');
    expect(normalizeAdguardStrategy('  DIRECT ')).toBe('DIRECT');
    expect(normalizeAdguardStrategy('RE\u0000JECT')).toBe('REJECT');
    expect(normalizeAdguardStrategy('A\u2028B\u009f')).toBe('AB');
    expect(normalizeAdguardStrategy('x'.repeat(100))).toBe('x'.repeat(80));
    // \u4e0e\u540e\u7aef\u540c\u5e8f\uff1a\u622a\u65ad\u540e\u518d\u5224\u65ad\u65e7\u54e8\u5175\uff08>80 \u4e14\u622a\u65ad\u53bb\u7a7a\u767d\u540e\u6070\u4e3a\u54e8\u5175\u503c\uff09\u3002
    expect(normalizeAdguardStrategy(`${'merge'}${' '.repeat(75)}x`)).toBe('REJECT');
    expect(normalizeAdguardStrategy(`${'dedupe'}${' '.repeat(74)}x`)).toBe('REJECT');
    expect(normalizeAdguardStrategy(`${'MERGE'}${' '.repeat(75)}x`)).toBe('REJECT');
    expect(normalizeAdguardStrategy(`${'A'.repeat(80)}x`)).toBe('A'.repeat(80));
  });

  it('安全下载基名与跳过项格式', () => {
    expect(safeDownloadBaseName('../a/b\\c\u0000', 'fallback')).toBe('abc');
    expect(safeDownloadBaseName(' .. ', 'fallback')).toBe('fallback');
    expect(formatSkippedEntry({ line: 3, reason: '原因', source: '来源' })).toBe(
      '第 3 行 · 原因 · 来源：来源',
    );
    expect(formatSkippedEntry({})).toBe('行 — · 无法转换');
    expect(skippedPanelTitle(200)).toBe('跳过项（200 条）');
    expect(skippedPanelTitle(201)).toBe('跳过项（显示前 200 / 共 201 条）');
    expect(emptyRuleFormatDescription('adguard', 'resource')).toBe('当前策略下没有可输出的规则。');
    expect(emptyRuleFormatDescription('mihomo-text', 'aggregate')).toBe(
      '当前聚合没有可转换的规则行。',
    );
  });
});

describe('规则聚合预览：默认与控件', () => {
  it('默认 AdGuard + REJECT，无合并去重控件，打开即请求', async () => {
    renderRulesDialog();
    const dialog = await screen.findByRole('dialog', { name: '规则格式预览' });
    expect(within(dialog).getByRole('tablist', { name: '输出格式' })).toBeInTheDocument();
    for (const label of ['mihomo 文本', 'mihomo YAML', 'sing-box', 'AdGuard']) {
      expect(within(dialog).getByRole('tab', { name: label })).toBeInTheDocument();
    }
    expect(within(dialog).getByRole('tab', { name: 'AdGuard' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const input = within(dialog).getByLabelText('AdGuard 策略') as HTMLInputElement;
    expect(input.value).toBe('REJECT');
    expect(input).toHaveAttribute('placeholder', 'REJECT');
    expect(input.maxLength).toBe(80);
    expect(within(dialog).getByText('默认 REJECT，可填自定义策略')).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/合并策略|合并|去重/);
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenCalledWith({
        aggregateId: 12,
        format: 'adguard',
        strategy: 'REJECT',
      }),
    );
  });
});

describe('规则聚合预览：非 AdGuard 格式', () => {
  it('不显示策略控件且请求不带 strategy', async () => {
    const user = userEvent.setup();
    renderRulesDialog();
    await screen.findByText('转换 2 条');
    apiMocks.ruleFormatPreview.mockClear();
    await user.click(screen.getByRole('tab', { name: 'mihomo 文本' }));
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenCalledWith({
        aggregateId: 12,
        format: 'mihomo-text',
      }),
    );
    expect(apiMocks.ruleFormatPreview.mock.calls.at(-1)?.[0]).not.toHaveProperty('strategy');
    expect(screen.queryByLabelText('AdGuard 策略')).toBeNull();
    expect(screen.queryByText(/^策略 /)).toBeNull();
    apiMocks.ruleFormatPreview.mockClear();
    await user.click(screen.getByRole('tab', { name: 'sing-box' }));
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenCalledWith({
        aggregateId: 12,
        format: 'sing-box',
      }),
    );
    expect(screen.getByTestId('code-preview')).toHaveAttribute('data-language', 'json');
  });
});

describe('规则聚合预览：策略归一与防抖', () => {
  it('空白/merge/dedupe 回落 REJECT，自定义策略重发', async () => {
    renderRulesDialog();
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(1));
    const input = screen.getByLabelText('AdGuard 策略') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  merge  ' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(2), {
      timeout: 1500,
    });
    expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith({
      aggregateId: 12,
      format: 'adguard',
      strategy: 'REJECT',
    });
    fireEvent.change(input, { target: { value: 'Dedupe' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(3), {
      timeout: 1500,
    });
    expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ strategy: 'REJECT' }),
    );
    fireEvent.change(input, { target: { value: ' DIRECT ' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(4), {
      timeout: 1500,
    });
    expect(await screen.findByText('策略 DIRECT')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(5), {
      timeout: 1500,
    });
    expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ strategy: 'REJECT' }),
    );
    const strategies = apiMocks.ruleFormatPreview.mock.calls.map(
      (call) => (call[0] as RulePreviewInput).strategy,
    );
    expect(strategies.every((value) => !/^(merge|dedupe)$/i.test(String(value ?? '')))).toBe(true);
  });
});

describe('规则聚合预览：统计与跳过项', () => {
  it('展示统计 chips 与跳过项行号原因来源', async () => {
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makeRulePreviewData(
        { format: 'adguard', strategy: 'REJECT' },
        {
          content: '||example.com^',
          stats: { format: 'adguard', converted: 4, skipped: 3, total: 7, strategy: 'REJECT' },
          skipped: [
            { line: 3, reason: '策略不匹配', source: '成员甲' },
            { reason: '缺少目标值' },
            { line: 9, reason: '', source: '' },
          ],
        },
      ),
    });
    renderRulesDialog();
    expect(await screen.findByText('转换 4 条')).toBeInTheDocument();
    expect(screen.getByText('跳过 3 条')).toBeInTheDocument();
    expect(screen.getByText('总计 7 条')).toBeInTheDocument();
    expect(screen.getByText('策略 REJECT')).toBeInTheDocument();
    expect(screen.getByText('跳过项（3 条）')).toBeInTheDocument();
    expect(screen.getByText('第 3 行 · 策略不匹配 · 来源：成员甲')).toBeInTheDocument();
    expect(screen.getByText('行 — · 缺少目标值')).toBeInTheDocument();
    expect(screen.getByText('第 9 行 · 无法转换')).toBeInTheDocument();
    expect(screen.queryByText(/已转换|已跳过/)).toBeNull();
  });

  it('超过 200 条只渲染前 200 并提示总数', async () => {
    const skipped = Array.from({ length: 205 }, (_, index) => ({
      line: index + 1,
      reason: `原因${index + 1}`,
      source: '成员',
    }));
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makeRulePreviewData(
        { format: 'adguard' },
        { skipped, stats: { format: 'adguard', converted: 0, skipped: 205, total: 205 } },
      ),
    });
    renderRulesDialog();
    expect(await screen.findByText('跳过项（显示前 200 / 共 205 条）')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(200);
    expect(screen.getByText('第 1 行 · 原因1 · 来源：成员')).toBeInTheDocument();
    expect(screen.queryByText(/原因201/)).toBeNull();
  });
});

describe('规则聚合预览：空态与注释内容', () => {
  it('空内容按格式显示不同空态', async () => {
    const user = userEvent.setup();
    apiMocks.ruleFormatPreview.mockImplementation(async (input: RulePreviewInput) => ({
      data: makeRulePreviewData(input, {
        content: '',
        stats: { format: input.format, converted: 0, skipped: 0, total: 0 },
      }),
    }));
    renderRulesDialog();
    expect(await screen.findByText('转换结果为空')).toBeInTheDocument();
    expect(screen.getByText('当前策略下没有可输出的规则。')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'mihomo 文本' }));
    expect(await screen.findByText('当前聚合没有可转换的规则行。')).toBeInTheDocument();
  });

  it('服务端返回空过滤器注释时按原文展示', async () => {
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makeRulePreviewData(
        { format: 'adguard' },
        {
          content: '! 空过滤器：没有匹配规则\n',
          stats: { format: 'adguard', converted: 0, skipped: 0, total: 0, strategy: 'REJECT' },
        },
      ),
    });
    renderRulesDialog();
    await screen.findByText('转换 0 条');
    expect(screen.getByTestId('code-preview').textContent).toContain('! 空过滤器');
    expect(screen.queryByText('转换结果为空')).toBeNull();
  });
});

describe('规则聚合预览：加载与失败', () => {
  it('加载中显示 LoadingState 与禁用生成中按钮', async () => {
    apiMocks.ruleFormatPreview.mockImplementationOnce(() => new Promise(() => {}));
    renderRulesDialog();
    expect(await screen.findByRole('status', { name: '正在生成预览' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成中…' })).toBeDisabled();
    expect(screen.queryByText('还没有预览结果。')).toBeNull();
  });

  it('失败显示预览失败 Alert 且重新生成可重试', async () => {
    const user = userEvent.setup();
    apiMocks.ruleFormatPreview.mockRejectedValueOnce(new Error('聚合预览失败'));
    renderRulesDialog();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('预览失败')).toBeInTheDocument();
    expect(within(alert).getByText('聚合预览失败')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('token=');
    expect(screen.queryByRole('button', { name: /下载/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: '重新生成' }));
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('转换 2 条')).toBeInTheDocument();
  });
});

describe('规则聚合预览：四格式下载', () => {
  it('按安全文件名下载当前内容并提示开始下载', async () => {
    const user = userEvent.setup();
    const cases = [
      ['mihomo 文本', 'mihomo-text', 'list', '# mihomo-text 内容'],
      ['mihomo YAML', 'mihomo-yaml', 'yaml', '# mihomo-yaml 内容'],
      ['sing-box', 'sing-box', 'sing-box.json', '# sing-box 内容'],
      ['AdGuard', 'adguard', 'adguard.txt', '! 策略：REJECT\n||example.com^'],
    ] as const;
    renderRulesDialog({
      publicPath: '/rules/proxy/demo?token=secret-token',
      stats: { hasAccessToken: true },
    });
    await screen.findByText('转换 2 条');
    for (const [tab, _format, ext, content] of cases) {
      await user.click(screen.getByRole('tab', { name: tab }));
      await waitFor(() => expect(screen.getByTestId('code-preview').textContent).toBe(content));
      downloadMocks.downloadText.mockClear();
      toastMocks.success.mockClear();
      const button = screen.getByRole('button', { name: `下载 .${ext}` });
      expect(button).toHaveAttribute('title', `demo.${ext}`);
      await user.click(button);
      expect(downloadMocks.downloadText).toHaveBeenCalledWith(`demo.${ext}`, content);
      expect(toastMocks.success).toHaveBeenCalledWith('开始下载');
    }
    expect(JSON.stringify(downloadMocks.downloadText.mock.calls)).not.toContain('secret-token');
  });

  it('下载文件名清洗路径分隔符、点与控制字符', async () => {
    const user = userEvent.setup();
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makeRulePreviewData({ format: 'adguard', strategy: 'REJECT' }),
    });
    renderRulesDialog({
      slug: '../evil/na\\me\u0000',
      name: '备用名称',
      publicPath: '/rules/proxy/evil?token=secret-token',
    });
    await screen.findByText('转换 2 条');
    const button = screen.getByRole('button', { name: '下载 .adguard.txt' });
    expect(button).toHaveAttribute('title', 'evilname.adguard.txt');
    await user.click(button);
    expect(downloadMocks.downloadText).toHaveBeenCalledWith(
      'evilname.adguard.txt',
      expect.any(String),
    );
  });
});

describe('规则聚合预览：无内容与下载失败', () => {
  it('无内容下载提示没有可下载的内容', async () => {
    const user = userEvent.setup();
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makeRulePreviewData(
        { format: 'adguard' },
        {
          content: '',
          stats: { format: 'adguard', converted: 0, skipped: 0, total: 0, strategy: 'REJECT' },
        },
      ),
    });
    renderRulesDialog();
    await screen.findByText('转换结果为空');
    await user.click(screen.getByRole('button', { name: '下载 .adguard.txt' }));
    expect(toastMocks.warn).toHaveBeenCalledWith('没有可下载的内容');
    expect(downloadMocks.downloadText).not.toHaveBeenCalled();
  });

  it('浏览器不支持下载时提示错误', async () => {
    const user = userEvent.setup();
    downloadMocks.downloadText.mockReturnValue(false);
    renderRulesDialog();
    await screen.findByText('转换 2 条');
    await user.click(screen.getByRole('button', { name: '下载 .adguard.txt' }));
    expect(toastMocks.error).toHaveBeenCalledWith('浏览器不支持下载');
    expect(toastMocks.success).not.toHaveBeenCalled();
  });
});

describe('规则聚合预览：复制内容与键盘', () => {
  it('复制当前预览内容', async () => {
    const user = userEvent.setup();
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    renderRulesDialog();
    await screen.findByText('转换 2 条');
    const content = screen.getByTestId('code-preview').textContent || '';
    expect(content).toContain('||example.com^');
    await user.click(screen.getByRole('button', { name: '复制内容' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(content));
    expect(toastMocks.success).toHaveBeenCalledWith('已复制');
  });

  it('方向键切换格式 Tab，Escape 关闭弹窗', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderRulesDialog({}, onOpenChange);
    await screen.findByText('转换 2 条');
    screen.getByRole('tab', { name: 'AdGuard' }).focus();
    await user.keyboard('{ArrowLeft}');
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith({
        aggregateId: 12,
        format: 'sing-box',
      }),
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

function fullAggregate(config: Record<string, unknown>, overrides: Partial<Aggregate> = {}) {
  return aggregate({ config, ...overrides });
}

describe('完整配置分区：未配置空态', () => {
  it('未配置模板显示提示与支持差异说明，无复制按钮且不生成链接', async () => {
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate()}
        formats={formats()}
      />,
    );
    const section = screen.getByTestId('full-config-links');
    expect(section.getAttribute('aria-labelledby')).toBe('full-config-links-title');
    expect(within(section).getByText('完整配置')).toBeInTheDocument();
    expect(section.textContent).toContain(
      '每条客户端一条链接：/sub/<slug>?full=1&target=<client>，返回节点与模板合并配置。',
    );
    expect(
      within(section).getByText(
        '未配置完整配置模板；在聚合编辑器「规则配置 / 完整配置」中编辑模板。',
      ),
    ).toBeInTheDocument();
    expect(section.textContent).toContain(
      'Surge、Quantumult X 的节点支持可能少于纯节点；Shadowrocket 内嵌节点未经真机验证。',
    );
    expect(within(section).queryAllByRole('button')).toHaveLength(0);
    await waitFor(() => expect(apiMocks.aggregate).toHaveBeenCalled());
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
  });
});

describe('完整配置分区：已配置顺序与掩码', () => {
  it('仅列已配置客户端、固定顺序、掩码显示且不泄漏真实 token', () => {
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={fullAggregate(
          {
            fullConfig: {
              templates: {
                quantumultx: 'https://example.com/qx.conf',
                bogus: 'https://example.com/bogus',
                loon: 7,
                mihomo: '/raw/file-a?token=real-secret',
              },
            },
          },
          { hasAccessToken: true },
        )}
        formats={formats()}
      />,
    );
    const section = screen.getByTestId('full-config-links');
    const labels = within(section)
      .getAllByText(/^(Clash \/ mihomo|Quantumult X)$/)
      .map((node) => node.textContent);
    expect(labels).toEqual(['Clash / mihomo', 'Quantumult X']);
    expect(section.textContent).toContain('/sub/demo?full=1&target=mihomo&token=****');
    expect(section.textContent).toContain('/sub/demo?full=1&target=quantumultx&token=****');
    expect(section.textContent).not.toContain('real-secret');
    expect(section.textContent).not.toContain('example.com');
    expect(screen.getByTestId('action-full-config-copy-mihomo')).toHaveAccessibleName(
      '复制完整配置链接：Clash / mihomo',
    );
    expect(screen.getByTestId('action-full-config-copy-quantumultx')).toHaveAccessibleName(
      '复制完整配置链接：Quantumult X',
    );
    expect(screen.getAllByRole('button', { name: /^复制链接：/ })).toHaveLength(14);
  });
});

describe('完整配置分区：未启用密钥复制', () => {
  it('未启用密钥时直接请求 { full } 并复制链接', async () => {
    const user = userEvent.setup();
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={fullAggregate({ fullConfig: { templates: { mihomo: '/raw/file-a' } } })}
        formats={formats()}
      />,
    );
    await user.click(screen.getByRole('button', { name: '复制完整配置链接：Clash / mihomo' }));
    await waitFor(() =>
      expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, { full: 'mihomo' }),
    );
    await waitFor(() =>
      expect(copyText).toHaveBeenCalledWith(
        'https://deck.example.com/sub/demo?full=1&target=mihomo',
        { sensitive: false },
      ),
    );
    expect(toastMocks.success).toHaveBeenCalledWith('已复制');
    expect(screen.getByTestId('full-config-links').textContent).not.toContain('token=');
  });
});

describe('完整配置分区：启用密钥受保护复制', () => {
  it('启用密钥时二次确认后以 sensitive 复制完整链接且页面只显示掩码', async () => {
    const user = userEvent.setup();
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const tokenUrl =
      'https://deck.example.com/sub/demo?full=1&target=quantumultx&token=secret-token';
    apiMocks.aggregateLink.mockResolvedValueOnce({
      data: {
        url: tokenUrl,
        publicPath: '/sub/demo',
        kind: 'substore',
        format: { id: 'quantumultx', label: 'quantumultx' },
        hasAccessToken: true,
      },
    });
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={fullAggregate(
          { fullConfig: { templates: { quantumultx: 'https://example.com/qx' } } },
          { hasAccessToken: true },
        )}
        formats={formats()}
      />,
    );
    const section = screen.getByTestId('full-config-links');
    expect(section.textContent).toContain('/sub/demo?full=1&target=quantumultx&token=****');
    expect(section.textContent).not.toContain('secret-token');
    await user.click(screen.getByRole('button', { name: '复制完整配置链接：Quantumult X' }));
    expect(await screen.findByText('复制受保护的链接？')).toBeInTheDocument();
    expect(copyText).not.toHaveBeenCalled();
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(tokenUrl, { sensitive: true }));
    expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, { full: 'quantumultx' });
    expect(document.body.textContent).not.toContain('secret-token');
  });
});

describe('完整配置分区：生成失败', () => {
  it('生成失败显示行内原因与 toast，不含 token', async () => {
    const user = userEvent.setup();
    apiMocks.aggregateLink.mockRejectedValueOnce(new Error('模板不存在'));
    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={fullAggregate({ fullConfig: { templates: { loon: '/raw/file-a' } } })}
        formats={formats()}
      />,
    );
    await user.click(screen.getByRole('button', { name: '复制完整配置链接：Loon' }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith('生成链接失败', '模板不存在'),
    );
    expect(screen.getByTestId('full-config-links').textContent).toContain('模板不存在');
    expect(document.body.textContent).not.toContain('token=');
  });
});

describe('规则聚合预览：Quantumult X 标签与下载', () => {
  it('标签在既有四项之后，请求 format=quantumultx 并下载 .qx.txt', async () => {
    const user = userEvent.setup();
    renderRulesDialog({ publicPath: '/rules/proxy/demo?token=secret-token' });
    await screen.findByText('转换 2 条');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'mihomo 文本',
      'mihomo YAML',
      'sing-box',
      'AdGuard',
      'Quantumult X',
    ]);
    apiMocks.ruleFormatPreview.mockClear();
    await user.click(screen.getByRole('tab', { name: 'Quantumult X' }));
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenCalledWith({
        aggregateId: 12,
        format: 'quantumultx',
      }),
    );
    expect(apiMocks.ruleFormatPreview.mock.calls.at(-1)?.[0]).not.toHaveProperty('strategy');
    await waitFor(() =>
      expect(screen.getByTestId('code-preview').textContent).toBe('host-suffix,example.com'),
    );
    expect(screen.getByTestId('code-preview')).toHaveAttribute('data-language', 'text');
    const button = screen.getByRole('button', { name: '下载 .qx.txt' });
    expect(button).toHaveAttribute('title', 'demo.qx.txt');
    await user.click(button);
    expect(downloadMocks.downloadText).toHaveBeenCalledWith(
      'demo.qx.txt',
      'host-suffix,example.com',
    );
  });
});

// ---------------- 订阅链接二维码（02-ui / 01 AC-01~AC-12） ----------------

function renderLinkDialog(aggregateValue: Aggregate = aggregate(), formatsValue = formats()) {
  return renderWithProviders(
    <AggregateLinkDialog
      open
      onOpenChange={vi.fn()}
      aggregate={aggregateValue}
      formats={formatsValue}
    />,
  );
}

const FORMAT_QR_REQUEST = {
  format: 'mihomo',
  includeUnsupportedProxy: false,
  prettyYaml: false,
  noFlow: false,
};
const QR_SECRET_TOKEN = 'qr-secret-token-abcdefghijklmnopqrstuvwxyz0123456789';
const QR_SECRET_URL = `https://deck.example.com/sub/demo?target=mihomo&token=${QR_SECRET_TOKEN}`;
const QR_FULL_SECRET_URL = `https://deck.example.com/sub/demo?full=1&target=quantumultx&token=${QR_SECRET_TOKEN}`;

function qrTrigger(name: string) {
  return screen.getByRole('button', { name });
}

function linkResponse(url: string, format = 'mihomo', hasAccessToken = false) {
  return {
    data: {
      url,
      publicPath: '/sub/demo',
      kind: 'substore',
      format: { id: format, label: format },
      hasAccessToken,
    },
  };
}

function mockProtectedLink(url: string, format = 'mihomo') {
  apiMocks.aggregateLink.mockResolvedValueOnce(linkResponse(url, format, true));
}

async function openProtectedQr(user: ReturnType<typeof userEvent.setup>) {
  mockProtectedLink(QR_SECRET_URL);
  await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: '显示二维码' }),
  );
  return screen.findByTestId('dialog-link-qr');
}

function deferredLink() {
  let resolveFn: (value: unknown) => void = () => {};
  apiMocks.aggregateLink.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFn = resolve;
      }),
  );
  return { resolve: (url: string, format = 'json') => resolveFn(linkResponse(url, format)) };
}

describe('二维码入口：格式行与空态', () => {
  it('订阅聚合 14 个格式行各有二维码按钮与可访问名，复制计数仍为 14', () => {
    renderLinkDialog();
    const formatButtons = FORMAT_NAMES.map(([, label]) =>
      screen.getByRole('button', { name: `显示二维码：${label}` }),
    );
    expect(formatButtons).toHaveLength(14);
    for (const button of formatButtons) {
      expect(button).toHaveAttribute('title', button.getAttribute('aria-label'));
    }
    expect(screen.getByTestId('action-qr-format-mihomo')).toHaveAccessibleName(
      '显示二维码：Clash.Meta (mihomo)',
    );
    expect(screen.getByTestId('action-qr-format-json')).toHaveAccessibleName(
      '显示二维码：Plain JSON',
    );
    expect(screen.getByTestId('action-qr-format-quantumultx')).toHaveAccessibleName(
      '显示二维码：QX (Quantumult X)',
    );
    expect(screen.getAllByRole('button', { name: /^显示二维码：/ })).toHaveLength(15);
    expect(screen.getAllByRole('button', { name: /^复制链接：/ })).toHaveLength(14);
    expect(screen.getByTestId('action-qr-default')).toHaveAccessibleName('显示二维码：公开地址');
    expect(screen.queryByTestId('action-qr-fixed')).toBeNull();
  });

  it('空格式列表不渲染格式行二维码，底部仍保留默认链接入口', () => {
    renderLinkDialog(aggregate(), []);
    expect(screen.queryAllByRole('button', { name: /^显示二维码：/ })).toHaveLength(1);
    expect(screen.getByTestId('action-qr-default')).toBeInTheDocument();
  });
});

describe('二维码入口：完整配置、固定链接与规则底部', () => {
  it('完整配置行按客户端提供二维码按钮，未配置时分区无按钮', () => {
    renderLinkDialog(
      fullAggregate({
        fullConfig: { templates: { quantumultx: '/raw/qx', mihomo: '/raw/mihomo' } },
      }),
    );
    const section = screen.getByTestId('full-config-links');
    expect(screen.getByTestId('action-qr-full-config-mihomo')).toHaveAccessibleName(
      '显示二维码：Clash / mihomo',
    );
    expect(screen.getByTestId('action-qr-full-config-quantumultx')).toHaveAccessibleName(
      '显示二维码：Quantumult X',
    );
    expect(within(section).getAllByRole('button', { name: /^显示二维码：/ })).toHaveLength(2);
    expect(screen.getByTestId('action-qr-default')).toHaveAccessibleName('显示二维码：公开地址');
  });

  it('固定链接（非订阅聚合）与规则聚合仅底部各有二维码入口', () => {
    const { unmount } = renderLinkDialog(aggregate({ kind: 'tvbox', publicPath: '/tvbox/demo' }));
    expect(screen.getByTestId('action-qr-fixed')).toHaveAccessibleName('显示二维码：演示聚合');
    expect(screen.getByTestId('action-qr-fixed')).toHaveAttribute('title', '显示二维码：演示聚合');
    expect(screen.getByTestId('action-qr-default')).toHaveAccessibleName('显示二维码：公开地址');
    unmount();

    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate({
          kind: 'rules',
          publicPath: '/rules/proxy/demo',
          hasAccessToken: true,
        })}
        formats={formats()}
      />,
    );
    expect(screen.queryByTestId('action-qr-fixed')).toBeNull();
    expect(screen.getByTestId('action-qr-default')).toHaveAccessibleName('显示二维码：受保护链接');
    expect(screen.getAllByRole('button', { name: /^显示二维码：/ })).toHaveLength(1);
  });
});

describe('二维码：公开链接内容一致', () => {
  it('格式行公开点击无确认框，请求参数同复制、编码入参等于接口 URL', async () => {
    const user = userEvent.setup();
    renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, FORMAT_QR_REQUEST));
    const dialog = await screen.findByTestId('dialog-link-qr');
    expect(within(dialog).getByText('订阅链接二维码')).toBeInTheDocument();
    expect(within(dialog).getByText('格式：Clash.Meta (mihomo)')).toBeInTheDocument();
    const svg = within(dialog).getByRole('img', {
      name: '订阅链接二维码：Clash.Meta (mihomo)',
    });
    expect(svg).toHaveAttribute('data-testid', 'link-qr-code');
    expect(qrMocks.inputs).toEqual(['https://deck.example.com/sub/demo']);
    expect(dialog.textContent).not.toContain('https://deck.example.com/sub/demo');
    expect(copyText).not.toHaveBeenCalled();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(1);
  });

  it('编码内容来自接口返回 url 而非 publicPath 拼接', async () => {
    const user = userEvent.setup();
    const apiUrl = 'https://other.example.test/sub/custom?target=json&extra=1';
    apiMocks.aggregateLink.mockResolvedValueOnce(linkResponse(apiUrl, 'json'));
    renderLinkDialog(aggregate({ publicPath: '/sub/demo' }));
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    await screen.findByTestId('dialog-link-qr');
    expect(qrMocks.inputs).toEqual([apiUrl]);
    expect(screen.getByTestId('dialog-link-qr').textContent).not.toContain(apiUrl);
  });
});

describe('二维码：完整配置、固定链接与底部参数一致', () => {
  it('完整配置行、固定链接与底部入口均以相同参数调用接口', async () => {
    const user = userEvent.setup();
    renderLinkDialog(
      fullAggregate({
        fullConfig: { templates: { mihomo: '/raw/mihomo' } },
      }),
    );
    await user.click(qrTrigger('显示二维码：Clash / mihomo'));
    const first = await screen.findByTestId('dialog-link-qr');
    expect(within(first).getByText('完整配置 · Clash / mihomo')).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, { full: 'mihomo' }),
    );
    expect(qrMocks.inputs).toEqual(['https://deck.example.com/sub/demo?full=1&target=mihomo']);
    await user.click(within(first).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());

    apiMocks.aggregateLink.mockClear();
    await user.click(qrTrigger('显示二维码：公开地址'));
    const second = await screen.findByTestId('dialog-link-qr');
    expect(within(second).getByText('默认链接')).toBeInTheDocument();
    await waitFor(() => expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, {}));
    await user.click(within(second).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    apiMocks.aggregateLink.mockClear();

    renderWithProviders(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate({ kind: 'tvbox', publicPath: '/tvbox/demo' })}
        formats={formats()}
      />,
    );
    await user.click(screen.getAllByTestId('action-qr-fixed')[0]);
    const fixedDialog = await screen.findByTestId('dialog-link-qr');
    expect(within(fixedDialog).getByText('聚合：演示聚合')).toBeInTheDocument();
    await waitFor(() => expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, {}));
  });
});

describe('二维码：格式选项与相邻复制参数一致', () => {
  it('格式选项变化时二维码请求与相邻复制参数一致', async () => {
    const user = userEvent.setup();
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    renderLinkDialog();
    await user.click(screen.getByLabelText('更易读的 YAML'));
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    await screen.findByTestId('dialog-link-qr');
    const qrCall = apiMocks.aggregateLink.mock.calls.at(-1);
    expect(qrCall?.[1]).toEqual({ ...FORMAT_QR_REQUEST, prettyYaml: true });
    await user.click(
      within(screen.getByTestId('dialog-link-qr')).getByRole('button', { name: '关闭' }),
    );
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    apiMocks.aggregateLink.mockClear();
    await user.click(screen.getByRole('button', { name: '复制链接：Clash.Meta (mihomo)' }));
    await waitFor(() => expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, qrCall?.[1]));
  });
});

describe('二维码：受保护确认（格式行）', () => {
  it('受保护格式行：先确认，取消/Esc 不请求，确认后展示并带警告', async () => {
    const user = userEvent.setup();
    renderLinkDialog(aggregate({ hasAccessToken: true }));
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('显示受保护链接的二维码？')).toBeInTheDocument();
    expect(confirm.textContent).toContain(
      '二维码包含访问密钥，扫码即可读取完整链接，请勿截图、拍照或公开分享。',
    );
    expect(within(confirm).getByRole('button', { name: '显示二维码' })).toBeInTheDocument();
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
    expect(screen.queryByTestId('dialog-link-qr')).toBeNull();

    await user.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
    expect(screen.queryByTestId('dialog-link-qr')).toBeNull();

    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
    expect(screen.queryByTestId('dialog-link-qr')).toBeNull();

    mockProtectedLink(QR_SECRET_URL);
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: '显示二维码' }),
    );
    const dialog = await screen.findByTestId('dialog-link-qr');
    expect(within(dialog).getByText('含访问密钥，请勿截图或分享')).toBeInTheDocument();
    expect(
      within(dialog).getByText('扫码即可读取完整链接，仅向自己的设备出示。'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('img')).toBeInTheDocument();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(1);
    expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, FORMAT_QR_REQUEST);
    expect(document.body.textContent).not.toContain(QR_SECRET_TOKEN);
    expect(document.body.innerHTML).not.toContain(QR_SECRET_TOKEN);
    expect(document.body.innerHTML).not.toContain(QR_SECRET_URL);
    expect(qrMocks.inputs).toEqual([QR_SECRET_URL]);
  });
});

describe('二维码：受保护确认（完整配置与底部）', () => {
  it('受保护完整配置行与底部入口同样确认并带警告', async () => {
    const user = userEvent.setup();
    renderLinkDialog(
      fullAggregate(
        { fullConfig: { templates: { quantumultx: '/raw/qx' } } },
        { hasAccessToken: true },
      ),
    );
    mockProtectedLink(QR_FULL_SECRET_URL, 'quantumultx');
    await user.click(qrTrigger('显示二维码：Quantumult X'));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: '显示二维码' }),
    );
    const dialog = await screen.findByTestId('dialog-link-qr');
    expect(within(dialog).getByText('完整配置 · Quantumult X')).toBeInTheDocument();
    expect(within(dialog).getByText('含访问密钥，请勿截图或分享')).toBeInTheDocument();
    expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, { full: 'quantumultx' });
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    apiMocks.aggregateLink.mockClear();

    mockProtectedLink(QR_SECRET_URL);
    await user.click(qrTrigger('显示二维码：受保护链接'));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: '显示二维码' }),
    );
    const footerDialog = await screen.findByTestId('dialog-link-qr');
    expect(within(footerDialog).getByText('默认链接')).toBeInTheDocument();
    expect(within(footerDialog).getByText('含访问密钥，请勿截图或分享')).toBeInTheDocument();
    expect(apiMocks.aggregateLink).toHaveBeenCalledWith(12, {});
  });
});

describe('二维码：受保护判定与相邻复制一致', () => {
  it('hasAccessToken 与启用密钥字段分别覆盖格式行与完整配置行', async () => {
    const user = userEvent.setup();
    const { unmount } = renderLinkDialog(
      fullAggregate(
        { fullConfig: { templates: { mihomo: '/raw/mihomo' } } },
        { hasAccessToken: false, keyCount: 1, enabledKeyCount: 1 },
      ),
    );
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await screen.findByTestId('dialog-link-qr');
    await user.click(
      within(screen.getByTestId('dialog-link-qr')).getByRole('button', { name: '关闭' }),
    );
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());

    await user.click(qrTrigger('显示二维码：Clash / mihomo'));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(1);
    unmount();

    renderLinkDialog(
      fullAggregate(
        { fullConfig: { templates: { mihomo: '/raw/mihomo' } } },
        { hasAccessToken: true, keyCount: 1, enabledKeyCount: 0 },
      ),
    );
    await user.click(qrTrigger('显示二维码：Clash / mihomo'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await screen.findByTestId('dialog-link-qr');
    await user.click(
      within(screen.getByTestId('dialog-link-qr')).getByRole('button', { name: '关闭' }),
    );
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });
});

describe('二维码：明文不泄漏', () => {
  it('弹层显示与关闭后：DOM/属性/日志/storage/Query 缓存均无完整链接与 token', async () => {
    const user = userEvent.setup();
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { queryClient } = renderLinkDialog(aggregate({ hasAccessToken: true }));
    const dialog = await openProtectedQr(user);
    const svg = within(dialog).getByRole('img');
    for (const text of [
      document.body.innerHTML,
      document.documentElement.outerHTML,
      svg.outerHTML,
      document.title,
      window.location.href,
      JSON.stringify(toastMocks),
      JSON.stringify(queryClient.getQueryCache().getAll()),
      JSON.stringify(queryClient.getMutationCache().getAll()),
    ]) {
      expect(text).not.toContain(QR_SECRET_TOKEN);
      expect(text).not.toContain(QR_SECRET_URL);
    }
    expect(svg.getAttribute('aria-label')).toBe('订阅链接二维码：Clash.Meta (mihomo)');
    expect(svg.querySelector('title')).toBeNull();
    expect(svg.querySelector('desc')).toBeNull();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(consoleSpy.mock.calls.flat().join(' ')).not.toContain(QR_SECRET_TOKEN);
    consoleSpy.mockRestore();

    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    expect(document.body.innerHTML).not.toContain(QR_SECRET_TOKEN);
    expect(screen.queryByRole('img', { name: /订阅链接二维码/ })).toBeNull();
  });
});

describe('二维码：关闭与焦点回归', () => {
  it('关闭按钮回焦触发按钮；重开重新请求且受保护再次确认', async () => {
    const user = userEvent.setup();
    renderLinkDialog(aggregate({ hasAccessToken: true }));
    const trigger = qrTrigger('显示二维码：Clash.Meta (mihomo)');
    const dialog = await openProtectedQr(user);
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    expect(trigger).toHaveFocus();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(1);

    await user.click(trigger);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(1);
  });

  it('Esc 只关闭二维码弹层并回焦，父订阅链接弹窗保持', async () => {
    const user = userEvent.setup();
    renderLinkDialog();
    const trigger = qrTrigger('显示二维码：Plain JSON');
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('dialog-link-qr')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    expect(screen.getByRole('dialog', { name: '订阅链接' })).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe('二维码：父弹窗关闭与聚合切换', () => {
  it('父弹窗关闭或切换聚合时二维码弹层同步关闭清空', async () => {
    const user = userEvent.setup();
    const { rerender } = renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    await screen.findByTestId('dialog-link-qr');
    rerender(
      <AggregateLinkDialog
        open={false}
        onOpenChange={vi.fn()}
        aggregate={aggregate()}
        formats={formats()}
      />,
    );
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());

    rerender(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate()}
        formats={formats()}
      />,
    );
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    await screen.findByTestId('dialog-link-qr');
    const callsBefore = apiMocks.aggregateLink.mock.calls.length;
    rerender(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate({ id: 13, slug: 'other' })}
        formats={formats()}
      />,
    );
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    expect(apiMocks.aggregateLink.mock.calls.length).toBe(callsBefore);
  });
});

describe('二维码：受保护确认随聚合切换重置', () => {
  it('确认框打开时切换聚合 → 确认框关闭且不发起链接请求', async () => {
    const user = userEvent.setup();
    const { rerender } = renderLinkDialog(aggregate({ hasAccessToken: true }));
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('显示受保护链接的二维码？')).toBeInTheDocument();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(0);

    rerender(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate({ id: 13, slug: 'other', hasAccessToken: true })}
        formats={formats()}
      />,
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.queryByText('显示受保护链接的二维码？')).toBeNull();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(0);
    expect(screen.queryByTestId('dialog-link-qr')).toBeNull();
  });

  it('切换聚合后再次点击二维码按钮 → 新确认框 → 确认后恰 1 次调用且参数为新聚合 id', async () => {
    const user = userEvent.setup();
    const { rerender } = renderLinkDialog(aggregate({ hasAccessToken: true }));
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    await screen.findByRole('alertdialog');
    rerender(
      <AggregateLinkDialog
        open
        onOpenChange={vi.fn()}
        aggregate={aggregate({ id: 13, slug: 'other', hasAccessToken: true })}
        formats={formats()}
      />,
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    mockProtectedLink(QR_SECRET_URL);
    await user.click(qrTrigger('显示二维码：Clash.Meta (mihomo)'));
    const confirm = await screen.findByRole('alertdialog');
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(0);
    await user.click(within(confirm).getByRole('button', { name: '显示二维码' }));
    await screen.findByTestId('dialog-link-qr');
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(1);
    expect(apiMocks.aggregateLink).toHaveBeenCalledWith(13, FORMAT_QR_REQUEST);
  });
});

describe('二维码：迟到响应与卸载清理', () => {
  it('关闭后到达的迟到响应被丢弃，不重开弹层也不报错', async () => {
    const user = userEvent.setup();
    const deferred = deferredLink();
    renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    const dialog = await screen.findByTestId('dialog-link-qr');
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    deferred.resolve('https://deck.example.com/sub/demo?target=json');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('dialog-link-qr')).toBeNull();
    expect(screen.queryByRole('img', { name: /订阅链接二维码/ })).toBeNull();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });

  it('组件卸载后在途请求返回不报错不 toast', async () => {
    const user = userEvent.setup();
    const deferred = deferredLink();
    const { unmount } = renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    await screen.findByTestId('dialog-link-qr');
    unmount();
    deferred.resolve('https://deck.example.com/sub/demo?target=json');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(toastMocks.success).not.toHaveBeenCalled();
  });
});

describe('二维码：加载态与禁用原因', () => {
  it('请求中显示加载态且可关闭；按钮禁用原因与 aria 关联', async () => {
    const user = userEvent.setup();
    apiMocks.aggregateLink.mockImplementationOnce(() => new Promise(() => {}));
    renderLinkDialog();
    const trigger = qrTrigger('显示二维码：Plain JSON');
    await user.click(trigger);
    const dialog = await screen.findByTestId('dialog-link-qr');
    expect(within(dialog).getAllByText('正在生成二维码…').length).toBeGreaterThan(0);
    expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(within(dialog).queryByRole('img')).toBeNull();
    await waitFor(() => expect(trigger).toBeDisabled());
    expect(trigger).toHaveAttribute('title', '正在生成二维码…');
    const describedBy = trigger.getAttribute('aria-describedby') || '';
    expect(document.getElementById(describedBy)?.textContent).toBe('正在生成二维码…');
    const closeButton = within(dialog).getByRole('button', { name: '关闭' });
    expect(closeButton).toBeEnabled();
    await user.click(closeButton);
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
  });

  it('无聚合对象时按钮禁用并给出暂无可显示的链接原因', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <AggregateLinkQrButton
        aggregate={null}
        request={{}}
        protectedMode={false}
        objectLabel="演示聚合"
        description="聚合：演示聚合"
        testId="action-qr-fixed"
      />,
    );
    const button = screen.getByTestId('action-qr-fixed');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '暂无可显示的链接');
    const describedBy = button.getAttribute('aria-describedby') || '';
    expect(document.getElementById(describedBy)?.textContent).toBe('暂无可显示的链接');
    await user.click(button);
    expect(apiMocks.aggregateLink).not.toHaveBeenCalled();
  });
});

describe('二维码：失败重试与编码超长', () => {
  it('接口失败显示生成失败 + 原因 + 重试/关闭并 toast，重试成功', async () => {
    const user = userEvent.setup();
    apiMocks.aggregateLink.mockRejectedValueOnce(new Error('模板不存在'));
    renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    const dialog = await screen.findByTestId('dialog-link-qr');
    expect(await within(dialog).findByText('生成失败')).toBeInTheDocument();
    expect(within(dialog).getByText('模板不存在')).toBeInTheDocument();
    expect(toastMocks.error).toHaveBeenCalledWith('生成链接失败', '模板不存在');
    expect(within(dialog).queryByRole('img')).toBeNull();
    expect(dialog.textContent).not.toContain('https://');
    await user.click(within(dialog).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(within(dialog).getByRole('img')).toBeInTheDocument());
    expect(within(dialog).queryByText('生成失败')).toBeNull();
    expect(apiMocks.aggregateLink).toHaveBeenCalledTimes(2);
  });

  it('非 Error 拒绝显示兜底中文原因且不含 [object Object]', async () => {
    const user = userEvent.setup();
    apiMocks.aggregateLink.mockRejectedValueOnce({ message: 'oops' });
    renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    const dialog = await screen.findByTestId('dialog-link-qr');
    expect(await within(dialog).findByText('发生未知错误')).toBeInTheDocument();
    expect(dialog.textContent).not.toContain('[object Object]');
  });

  it('编码超长显示固定文案、不渲染二维码、无重试、不 toast', async () => {
    const user = userEvent.setup();
    apiMocks.aggregateLink.mockResolvedValueOnce(
      linkResponse(`https://deck.example.com/${'a'.repeat(2400)}`, 'json'),
    );
    renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    const dialog = await screen.findByTestId('dialog-link-qr');
    expect(await within(dialog).findByText('链接过长，无法生成二维码')).toBeInTheDocument();
    expect(within(dialog).getByText('请改用复制链接，或缩短公开地址后重试。')).toBeInTheDocument();
    expect(within(dialog).queryByRole('img')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '重试' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeInTheDocument();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });
});

describe('二维码：可访问性、尺寸与零外部请求', () => {
  it('弹层有可访问名与描述关联，读屏状态随状态变化', async () => {
    const user = userEvent.setup();
    renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    const dialog = await screen.findByRole('dialog', { name: '订阅链接二维码' });
    const describedBy = dialog.getAttribute('aria-describedby') || '';
    expect(document.getElementById(describedBy)?.textContent).toBe('格式：Plain JSON');
    expect(within(dialog).getByRole('status')).toHaveTextContent('二维码显示中，请使用手机扫码。');
    expect(within(dialog).getByText('用手机相机或客户端扫码打开。')).toBeInTheDocument();
  });

  it('键盘 Enter 打开、Esc 关闭并回焦；二维码按钮与图像尺寸类固定', async () => {
    const user = userEvent.setup();
    renderLinkDialog();
    const trigger = qrTrigger('显示二维码：Plain JSON');
    expect(trigger.className).toContain('w-9');
    expect(trigger.className).toContain('max-lg:h-11');
    expect(trigger.className).toContain('max-lg:w-11');
    trigger.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByTestId('dialog-link-qr');
    const svg = within(dialog).getByRole('img');
    expect(svg.getAttribute('class') || '').toContain('w-[min(240px,100%)]');
    expect(svg).toHaveAttribute('shape-rendering', 'crispEdges');
    const [, , width, height] = (svg.getAttribute('viewBox') || '').split(' ').map(Number);
    expect(width).toBeGreaterThan(17);
    expect(width).toBe(height);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('dialog-link-qr')).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it('除既有 aggregateLink 外无新增网络请求或外部图片/脚本', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderLinkDialog();
    await user.click(qrTrigger('显示二维码：Plain JSON'));
    await screen.findByTestId('dialog-link-qr');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(document.querySelectorAll('img[src], iframe, script[src]')).toHaveLength(0);
    expect(document.querySelector('svg image')).toBeNull();
    fetchSpy.mockRestore();
  });
});
