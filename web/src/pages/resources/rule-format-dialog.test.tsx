import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ResourceView, RuleFormatPreviewResponse } from '@/lib/contracts/generated';
import type * as EditorUtils from './editor/editor-utils';
import { copyText } from '@/lib/copy';
import { renderWithProviders } from '@/test/utils';
import { RuleFormatDialog } from './rule-format-dialog';

const apiMocks = vi.hoisted(() => ({ ruleFormatPreview: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));
const downloadMocks = vi.hoisted(() => ({ downloadText: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('./editor/editor-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof EditorUtils>();
  return { ...actual, downloadText: downloadMocks.downloadText };
});
vi.mock('@/components/common/lazy-code-editor', () => ({
  LazyCodeEditor: ({
    value,
    language,
    ariaLabel,
  }: {
    value: string;
    language?: string;
    ariaLabel?: string;
  }) => (
    <pre data-testid="code-preview" data-language={language} aria-label={ariaLabel}>
      {value}
    </pre>
  ),
}));

type PreviewInput = {
  resourceId?: number;
  aggregateId?: number;
  format?: string;
  strategy?: string;
};
type PreviewData = RuleFormatPreviewResponse['data'];

function makePreviewData(input: PreviewInput, overrides: Partial<PreviewData> = {}): PreviewData {
  const format = input.format || 'mihomo-text';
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

function resource(overrides: Partial<ResourceView> = {}): ResourceView {
  return {
    id: 7,
    slug: 'my-res',
    name: '我的规则资源',
    kind: 'rules',
    ruleType: 'proxy',
    format: 'text',
    enabled: true,
    revision: 2,
    content: '',
    ...overrides,
  };
}

function renderDialog(
  overrides: Partial<ResourceView> = {},
  onOpenChange: (open: boolean) => void = vi.fn(),
) {
  return renderWithProviders(
    <RuleFormatDialog open onOpenChange={onOpenChange} resource={resource(overrides)} />,
  );
}

beforeEach(() => {
  apiMocks.ruleFormatPreview.mockReset();
  apiMocks.ruleFormatPreview.mockImplementation(async (input: PreviewInput) => ({
    data: makePreviewData(input),
  }));
  downloadMocks.downloadText.mockReset();
  downloadMocks.downloadText.mockReturnValue(true);
  toastMocks.success.mockClear();
  toastMocks.error.mockClear();
  toastMocks.warn.mockClear();
  toastMocks.info.mockClear();
  vi.mocked(copyText).mockReset();
});

describe('单资源规则格式：默认与 AdGuard', () => {
  it('默认 mihomo-text 不显示策略且请求不带 strategy', async () => {
    renderDialog();
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenCalledWith({
        resourceId: 7,
        format: 'mihomo-text',
      }),
    );
    expect(apiMocks.ruleFormatPreview.mock.calls[0]?.[0]).not.toHaveProperty('strategy');
    expect(screen.queryByLabelText('AdGuard 策略')).toBeNull();
    expect(await screen.findByText('转换 2 条')).toBeInTheDocument();
    expect(screen.queryByText(/已转换|已跳过/)).toBeNull();
  });

  it('切 AdGuard 显示策略默认 REJECT，非 AdGuard 隐藏并省略 strategy', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('转换 2 条');
    await user.click(screen.getByRole('tab', { name: 'AdGuard' }));
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith({
        resourceId: 7,
        format: 'adguard',
        strategy: 'REJECT',
      }),
    );
    const input = screen.getByLabelText('AdGuard 策略') as HTMLInputElement;
    expect(input.value).toBe('REJECT');
    expect(input).toHaveAttribute('placeholder', 'REJECT');
    expect(input.maxLength).toBe(80);
    expect(screen.getByText('默认 REJECT，可填自定义策略')).toBeInTheDocument();
    expect(await screen.findByText('策略 REJECT')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'sing-box' }));
    await waitFor(() =>
      expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith({
        resourceId: 7,
        format: 'sing-box',
      }),
    );
    expect(screen.queryByLabelText('AdGuard 策略')).toBeNull();
  });
});

describe('单资源规则格式：策略归一', () => {
  it('自定义策略原样发送，merge/dedupe 与空白回落 REJECT', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('转换 2 条');
    await user.click(screen.getByRole('tab', { name: 'AdGuard' }));
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(2));
    const input = screen.getByLabelText('AdGuard 策略') as HTMLInputElement;
    fireEvent.change(input, { target: { value: ' DIRECT ' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(3));
    expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ strategy: 'DIRECT' }),
    );
    expect(await screen.findByText('策略 DIRECT')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: ' merge ' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(4));
    expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ strategy: 'REJECT' }),
    );
    fireEvent.change(input, { target: { value: 'Dedupe' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(5));
    expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ strategy: 'REJECT' }),
    );
    fireEvent.change(input, { target: { value: '' } });
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(6));
    expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ strategy: 'REJECT' }),
    );
    const strategies = apiMocks.ruleFormatPreview.mock.calls.map(
      (call) => (call[0] as PreviewInput).strategy,
    );
    expect(strategies.every((value) => !/^(merge|dedupe)$/i.test(String(value ?? '')))).toBe(true);
  });
});

describe('单资源规则格式：统计与跳过项', () => {
  it('统计不含已字，跳过项展示行号原因来源并截断前 200 条', async () => {
    const skipped = Array.from({ length: 205 }, (_, index) => ({
      line: index + 1,
      reason: `原因${index + 1}`,
      source: index === 0 ? '来源资源' : '',
    }));
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makePreviewData(
        { format: 'mihomo-text' },
        {
          stats: { converted: 5, skipped: 205, total: 210 },
          skipped,
        },
      ),
    });
    renderDialog();
    expect(await screen.findByText('转换 5 条')).toBeInTheDocument();
    expect(screen.getByText('跳过 205 条')).toBeInTheDocument();
    expect(screen.getByText('总计 210 条')).toBeInTheDocument();
    expect(screen.getByText('跳过项（显示前 200 / 共 205 条）')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(200);
    expect(screen.getByText('第 1 行 · 原因1 · 来源：来源资源')).toBeInTheDocument();
    expect(screen.getByText('第 2 行 · 原因2')).toBeInTheDocument();
    expect(screen.queryByText(/原因201/)).toBeNull();
    expect(screen.queryByText(/已转换|已跳过/)).toBeNull();
  });

  it('无行号与空原因使用兜底格式', async () => {
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makePreviewData(
        { format: 'mihomo-text' },
        { skipped: [{ reason: '' }, { line: 4, reason: '不支持', source: '成员' }] },
      ),
    });
    renderDialog();
    expect(await screen.findByText('行 — · 无法转换')).toBeInTheDocument();
    expect(screen.getByText('第 4 行 · 不支持 · 来源：成员')).toBeInTheDocument();
  });
});

describe('单资源规则格式：空态', () => {
  it('空内容按格式显示不同空态，无内容下载提示', async () => {
    const user = userEvent.setup();
    apiMocks.ruleFormatPreview.mockImplementation(async (input: PreviewInput) => ({
      data: makePreviewData(input, {
        content: '',
        stats: { format: input.format, converted: 0, skipped: 0, total: 0 },
      }),
    }));
    renderDialog();
    expect(await screen.findByText('转换结果为空')).toBeInTheDocument();
    expect(screen.getByText('当前资源没有可转换的规则行。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '下载 .list' }));
    expect(toastMocks.warn).toHaveBeenCalledWith('没有可下载的内容');
    await user.click(screen.getByRole('tab', { name: 'AdGuard' }));
    expect(await screen.findByText('当前策略下没有可输出的规则。')).toBeInTheDocument();
  });
});

describe('单资源规则格式：四格式下载', () => {
  it('按扩展名与安全基名下载当前内容并提示', async () => {
    const user = userEvent.setup();
    const cases = [
      ['mihomo 文本', 'list', '# mihomo-text 内容'],
      ['mihomo YAML', 'yaml', '# mihomo-yaml 内容'],
      ['sing-box', 'sing-box.json', '# sing-box 内容'],
      ['AdGuard', 'adguard.txt', '! 策略：REJECT\n||example.com^'],
    ] as const;
    renderDialog();
    await screen.findByText('转换 2 条');
    for (const [tab, ext, content] of cases) {
      await user.click(screen.getByRole('tab', { name: tab }));
      await waitFor(() => expect(screen.getByTestId('code-preview').textContent).toBe(content));
      downloadMocks.downloadText.mockClear();
      toastMocks.success.mockClear();
      const button = screen.getByRole('button', { name: `下载 .${ext}` });
      expect(button).toHaveAttribute('title', `my-res.${ext}`);
      await user.click(button);
      expect(downloadMocks.downloadText).toHaveBeenCalledWith(`my-res.${ext}`, content);
      expect(toastMocks.success).toHaveBeenCalledWith('开始下载');
    }
  });

  it('文件名清洗路径分隔符与控制字符并提示浏览器不支持', async () => {
    const user = userEvent.setup();
    downloadMocks.downloadText.mockReturnValue(false);
    renderDialog({ slug: '../bad/na\\me\u0000', name: '备用' });
    await screen.findByText('转换 2 条');
    const button = screen.getByRole('button', { name: '下载 .list' });
    expect(button).toHaveAttribute('title', 'badname.list');
    await user.click(button);
    expect(downloadMocks.downloadText).toHaveBeenCalledWith('badname.list', expect.any(String));
    expect(toastMocks.error).toHaveBeenCalledWith('浏览器不支持下载');
  });
});

describe('单资源规则格式：加载、错误与复制', () => {
  it('加载中显示正在生成预览', async () => {
    apiMocks.ruleFormatPreview.mockImplementationOnce(() => new Promise(() => {}));
    renderDialog();
    expect(await screen.findByRole('status', { name: '正在生成预览' })).toBeInTheDocument();
    expect(screen.queryByText('转换结果为空')).toBeNull();
  });

  it('请求失败显示预览失败并可重试', async () => {
    const user = userEvent.setup();
    apiMocks.ruleFormatPreview.mockRejectedValueOnce(new Error('单资源预览失败'));
    renderDialog();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('预览失败')).toBeInTheDocument();
    expect(within(alert).getByText('单资源预览失败')).toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.ruleFormatPreview).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('转换 2 条')).toBeInTheDocument();
  });

  it('复制内容与停用资源提示', async () => {
    const user = userEvent.setup();
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    renderDialog({ enabled: false });
    expect(screen.getByText('资源停用；预览和下载仍可用。')).toBeInTheDocument();
    await screen.findByText('转换 2 条');
    const content = screen.getByTestId('code-preview').textContent || '';
    expect(content).toContain('# mihomo-text 内容');
    await user.click(screen.getByRole('button', { name: '复制内容' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(content));
    expect(toastMocks.success).toHaveBeenCalledWith('已复制');
  });
});

describe('单资源规则格式：服务端跳过项上限', () => {
  it('服务端仅返回前 500 条时仍按 stats.skipped 显示总数并只渲染前 200', async () => {
    const skipped = Array.from({ length: 500 }, (_, index) => ({
      line: index + 1,
      reason: `原因${index + 1}`,
    }));
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makePreviewData(
        { format: 'adguard' },
        { stats: { format: 'adguard', converted: 0, skipped: 2800, total: 2800 }, skipped },
      ),
    });
    renderDialog();
    expect(await screen.findByText('跳过 2800 条')).toBeInTheDocument();
    expect(screen.getByText('总计 2800 条')).toBeInTheDocument();
    expect(screen.getByText('跳过项（显示前 200 / 共 2800 条）')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(200);
    expect(screen.getByText('第 1 行 · 原因1')).toBeInTheDocument();
    expect(screen.queryByText(/原因201/)).toBeNull();
    expect(screen.queryByText(/原因500/)).toBeNull();
  });

  it('mihomo 文本预览同样按 stats.skipped 显示总数并只渲染前 200', async () => {
    const skipped = Array.from({ length: 500 }, (_, index) => ({
      line: index + 1,
      reason: `原因${index + 1}`,
    }));
    apiMocks.ruleFormatPreview.mockResolvedValueOnce({
      data: makePreviewData(
        { format: 'mihomo-text' },
        {
          stats: { format: 'mihomo-text', converted: 0, skipped: 2800, total: 2800 },
          skipped,
        },
      ),
    });
    renderDialog();
    expect(await screen.findByText('跳过 2800 条')).toBeInTheDocument();
    expect(screen.getByText('总计 2800 条')).toBeInTheDocument();
    expect(screen.getByText('跳过项（显示前 200 / 共 2800 条）')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(200);
    expect(screen.getByText('第 1 行 · 原因1')).toBeInTheDocument();
    expect(screen.queryByText(/原因201/)).toBeNull();
    expect(screen.queryByText(/原因500/)).toBeNull();
  });
});

describe('单资源规则格式：Quantumult X', () => {
  it('标签在既有四项之后，请求 format=quantumultx 并下载 .qx.txt', async () => {
    const user = userEvent.setup();
    renderDialog();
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
      expect(apiMocks.ruleFormatPreview).toHaveBeenLastCalledWith({
        resourceId: 7,
        format: 'quantumultx',
      }),
    );
    expect(apiMocks.ruleFormatPreview.mock.calls[0]?.[0]).not.toHaveProperty('strategy');
    await waitFor(() =>
      expect(screen.getByTestId('code-preview').textContent).toBe('host-suffix,example.com'),
    );
    expect(screen.getByTestId('code-preview')).toHaveAttribute('data-language', 'text');
    const button = screen.getByRole('button', { name: '下载 .qx.txt' });
    expect(button).toHaveAttribute('title', 'my-res.qx.txt');
    await user.click(button);
    expect(downloadMocks.downloadText).toHaveBeenCalledWith(
      'my-res.qx.txt',
      'host-suffix,example.com',
    );
  });
});
