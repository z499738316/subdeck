import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { formatCompact, formatCost, formatNumber } from '@/lib/format';
import { AiKeyUsageSection } from './ai-key-usage-panel';
import { keyAggregateOptions, keyUsageIdentity, keyUsageUnitParts } from './ai-key-usage-model';
import { parseAiKeyUsage } from './log-model';
import { makeAiKeyUsage, makeAiKeyUsageRow } from './logs-fixtures';

const apiMocks = vi.hoisted(() => ({ aiUsageKeys: vi.fn(), aiUsageExport: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <output data-testid="nav-type">{navigationType}</output>
    </div>
  );
}

function renderSection(
  options: {
    route?: string;
    range?: '24h' | '7d' | '30d';
    aggregates?: Array<{ aggregateId: number | null; aggregate: string }>;
  } = {},
) {
  return renderWithProviders(
    <>
      <LocationProbe />
      <AiKeyUsageSection
        range={options.range ?? '24h'}
        aggregates={options.aggregates ?? [{ aggregateId: 1, aggregate: '主聚合' }]}
      />
    </>,
    { route: options.route ?? '/logs?tab=ai' },
  );
}

function stubUrl(): void {
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:mock'),
    revokeObjectURL: vi.fn(),
  });
}

function rowByText(table: HTMLElement, text: string): HTMLElement {
  const row = within(table)
    .getAllByRole('row')
    .find((item) => item.textContent?.includes(text));
  expect(row).toBeTruthy();
  return row as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.aiUsageKeys.mockResolvedValue(makeAiKeyUsage());
  apiMocks.aiUsageExport.mockResolvedValue({
    blob: new Blob(['csv']),
    filename: 'subdeck-ai-usage-keys.csv',
    meta: { rows: 1, truncated: false },
  });
});

describe('按访问密钥 · 查询参数与聚合筛选', () => {
  it('默认请求 range/page/pageSize，并从 URL 恢复 keyAggregate 与 keyPage', async () => {
    renderSection();
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenCalledWith({
        range: '24h',
        page: 1,
        pageSize: 20,
      }),
    );
    const first = apiMocks.aiUsageKeys.mock.calls[0][0];
    expect(first).not.toHaveProperty('aggregateId');
  });

  it('URL keyAggregate/keyPage 与共享 range 映射到查询参数', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        pagination: { page: 2, pageSize: 20, total: 45, totalPages: 3, hasMore: true },
      }),
    );
    renderSection({ route: '/logs?tab=ai&keyAggregate=2&keyPage=2', range: '7d' });
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenCalledWith({
        range: '7d',
        aggregateId: 2,
        page: 2,
        pageSize: 20,
      }),
    );
  });
});

describe('按访问密钥 · 查询参数与聚合筛选交互', () => {
  it('筛选聚合写 URL、回第 1 页、push 并可切回全部聚合', async () => {
    const user = userEvent.setup();
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        data: [makeAiKeyUsageRow({ aggregateId: 2, aggregateName: '行内聚合' })],
        pagination: { page: 2, pageSize: 20, total: 45, totalPages: 3, hasMore: true },
      }),
    );
    renderSection({ route: '/logs?tab=ai&keyPage=2' });
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenCalledWith({
        range: '24h',
        page: 2,
        pageSize: 20,
      }),
    );
    await user.click(screen.getByRole('combobox', { name: '筛选聚合' }));
    expect(await screen.findByRole('option', { name: '全部聚合' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '主聚合 (#1)' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: '行内聚合 (#2)' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenLastCalledWith({
        range: '24h',
        aggregateId: 2,
        page: 1,
        pageSize: 20,
      }),
    );
    let search = screen.getByTestId('location').textContent || '';
    expect(search).toContain('keyAggregate=2');
    expect(search).not.toContain('keyPage=');
    expect(screen.getByTestId('nav-type').textContent).toBe('PUSH');

    await user.click(screen.getByRole('combobox', { name: '筛选聚合' }));
    await user.click(await screen.findByRole('option', { name: '全部聚合' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenLastCalledWith({
        range: '24h',
        page: 1,
        pageSize: 20,
      }),
    );
    search = screen.getByTestId('location').textContent || '';
    expect(search).not.toContain('keyAggregate=');
    expect(search).not.toContain('keyPage=');
  });
});

describe('按访问密钥 · 聚合筛选选项', () => {
  it('聚合筛选选项合并流量聚合与当前行去重，优先流量名称，忽略无 id', () => {
    const options = keyAggregateOptions(
      [
        { aggregateId: 1, aggregate: '流量聚合' },
        { aggregateId: null, aggregate: '历史聚合' },
      ],
      [
        { ...makeRow(), aggregateId: 1, aggregateName: '行内旧名' },
        { ...makeRow(), aggregateId: 2, aggregateName: '行内聚合' },
        { ...makeRow(), aggregateId: null, aggregateName: '历史行内' },
      ],
      9,
    );
    expect(options.map((option) => option.id)).toEqual([1, 2, 9]);
    expect(options[0].label).toBe('流量聚合 (#1)');
    expect(options[1].label).toBe('行内聚合 (#2)');
    expect(options[2].label).toBe('#9');
  });
});

function makeRow(overrides: Record<string, unknown> = {}) {
  const parsed = parseAiKeyUsage(makeAiKeyUsage() as never);
  return { ...parsed.items[0], ...overrides };
}

describe('按访问密钥 · 分页与越界修正', () => {
  it('使用服务端分页：ListPagination 显示总数，翻页写 keyPage 并 push', async () => {
    const user = userEvent.setup();
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        pagination: { page: 1, pageSize: 20, total: 45, totalPages: 3, hasMore: true },
      }),
    );
    renderSection();
    const pagination = await screen.findByTestId('ai-usage-keys-pagination');
    expect(pagination.textContent).toContain('共 45 行 · 第 1/3 页 · 每页 20 行');
    expect(screen.queryByText(/共 1 条/)).not.toBeInTheDocument();
    await user.click(within(pagination).getByRole('button', { name: '下一页' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenLastCalledWith({
        range: '24h',
        page: 2,
        pageSize: 20,
      }),
    );
    expect(screen.getByTestId('location').textContent).toContain('keyPage=2');
    expect(screen.getByTestId('nav-type').textContent).toBe('PUSH');
  });

  it('page > totalPages 且 total > 0 时 replace 回 totalPages 重取', async () => {
    apiMocks.aiUsageKeys.mockImplementation(async (params: { page?: number }) =>
      params.page === 5
        ? makeAiKeyUsage({
            data: [],
            pagination: { page: 5, pageSize: 20, total: 42, totalPages: 3, hasMore: false },
          })
        : makeAiKeyUsage({
            pagination: { page: 3, pageSize: 20, total: 42, totalPages: 3, hasMore: false },
          }),
    );
    renderSection({ route: '/logs?tab=ai&keyPage=5' });
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenLastCalledWith({
        range: '24h',
        page: 3,
        pageSize: 20,
      }),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).toContain('keyPage=3');
    });
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });
});

describe('按访问密钥 · total=0 越界修正', () => {
  it('total=0 时删除 keyPage 并显示空态', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        data: [],
        pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1, hasMore: false },
      }),
    );
    renderSection({ route: '/logs?tab=ai&keyPage=2' });
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('keyPage=');
    });
    expect(await screen.findByText('当前范围没有密钥用量')).toBeInTheDocument();
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });
});

describe('按访问密钥 · 四态、对账与导出禁用', () => {
  it('加载态：meta 与骨架、导出禁用', async () => {
    apiMocks.aiUsageKeys.mockReturnValue(new Promise(() => undefined));
    renderSection();
    expect(screen.getAllByText('正在读取密钥用量').length).toBeGreaterThan(0);
    expect(screen.getByRole('status', { name: '正在读取密钥用量' })).toBeInTheDocument();
    const button = screen.getByRole('button', { name: '导出按访问密钥 CSV' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '当前筛选没有可导出的数据');
  });

  it('错误态：读取失败 + 重试，导出禁用', async () => {
    const user = userEvent.setup();
    apiMocks.aiUsageKeys
      .mockRejectedValueOnce(new Error('后端不可用'))
      .mockResolvedValue(makeAiKeyUsage());
    renderSection();
    expect(await screen.findByText('读取失败')).toBeInTheDocument();
    expect(screen.getByText('密钥用量读取失败')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: '导出按访问密钥 CSV' });
    expect(button).toBeDisabled();
    const alert = screen.getByText('密钥用量读取失败').closest('[role="alert"]') as HTMLElement;
    await user.click(within(alert).getByRole('button', { name: /重试/ }));
    await waitFor(() => expect(apiMocks.aiUsageKeys).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('ai-keys-table')).toBeInTheDocument();
  });

  it('空态：meta 追加无数据提示与脚注、导出禁用', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        data: [],
        pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1, hasMore: false },
      }),
    );
    renderSection();
    expect(
      await screen.findByText('归属 0 次 · 未归属 0 次 · 合计 0 次 · 当前筛选没有可导出的数据'),
    ).toBeInTheDocument();
    expect(screen.getByText('当前范围没有密钥用量')).toBeInTheDocument();
    expect(
      screen.getByText('切换范围或聚合筛选；历史请求汇总为「未归属（历史）」。'),
    ).toBeInTheDocument();
    const button = screen.getByRole('button', { name: '导出按访问密钥 CSV' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '当前筛选没有可导出的数据');
  });
});

describe('按访问密钥 · 对账与脚注', () => {
  it('成功 meta 优先；缺失时用当前行合计兜底，无行时显示 —', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        meta: {
          range: '24h',
          since: '2026-11-11T00:00:00.000Z',
          totalRequests: 15,
          attributedRequests: 12,
          unattributedRequests: 3,
        },
      }),
    );
    const first = renderSection();
    expect(await screen.findByText('归属 12 次 · 未归属 3 次 · 合计 15 次')).toBeInTheDocument();
    first.unmount();

    apiMocks.aiUsageKeys.mockResolvedValue({
      ...makeAiKeyUsage({
        data: [
          makeAiKeyUsageRow({ requests: 5 }),
          makeAiKeyUsageRow({ keyStatus: 'unattributed', keyId: null, requests: 2 }),
        ],
      }),
      meta: undefined,
    });
    const second = renderSection();
    expect(await screen.findByText('归属 5 次 · 未归属 2 次 · 合计 7 次')).toBeInTheDocument();
    second.unmount();

    apiMocks.aiUsageKeys.mockResolvedValue({
      ...makeAiKeyUsage({
        data: [],
        pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1, hasMore: false },
      }),
      meta: undefined,
    });
    renderSection();
    expect(
      await screen.findByText('归属 — 次 · 未归属 — 次 · 合计 — 次 · 当前筛选没有可导出的数据'),
    ).toBeInTheDocument();
  });

  it('脚注三行原文', async () => {
    renderSection();
    await screen.findByTestId('ai-keys-table');
    expect(
      screen.getByText('未归属（历史）按聚合汇总，不回填归属；密钥删除后保留历史行。'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '含失败、499 与网关 429；不含鉴权失败、探活、/v1/models 与视频查询/下载；重试与切换只计 1 次请求。',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Token 与费用口径同上方；count_tokens 计入请求，不计 Token 与费用。'),
    ).toBeInTheDocument();
  });
});

describe('按访问密钥 · 列渲染与状态', () => {
  it('聚合/密钥标识、状态徽标、请求次行与 Token/缓存格式', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        data: [
          makeAiKeyUsageRow({
            aggregateName: '一个很长的聚合名称用于截断测试',
            keyName: '手机',
            keyMask: '****abcd',
            keyId: 7,
            inputTokens: 12345,
            outputTokens: 678,
            cacheReadTokens: 901,
            cacheWriteTokens: 12,
            failures: 2,
          }),
        ],
      }),
    );
    renderSection();
    const table = await screen.findByTestId('ai-keys-table');
    expect(within(table).getByRole('columnheader', { name: '聚合' })).toBeInTheDocument();
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((item) => item.textContent),
    ).toEqual(['聚合', '访问密钥', '请求', '输入', '输出', '缓存', '单位用量', '费用', '费用状态']);
    const row = rowByText(table, '手机');
    const aggregateName = within(row).getByText('一个很长的聚合名称用于截断测试');
    expect(aggregateName).toHaveClass('truncate');
    expect(aggregateName).toHaveAttribute('title', '一个很长的聚合名称用于截断测试');
    expect(within(row).getByText('启用')).toBeInTheDocument();
    expect(within(row).getByText('****abcd')).toBeInTheDocument();
    expect(within(row).getByText('#7')).toBeInTheDocument();
    expect(within(row).getByTitle(formatNumber(12345))).toHaveTextContent(formatCompact(12345));
    expect(within(row).getByTitle(formatNumber(678))).toHaveTextContent(formatCompact(678));
    expect(within(row).getByText(`读 ${formatCompact(901)}`)).toBeInTheDocument();
    expect(within(row).getByText(`写 ${formatCompact(12)}`)).toBeInTheDocument();
    expect(
      within(row).getByTitle(`读 ${formatNumber(901)} / 写 ${formatNumber(12)}`),
    ).toBeInTheDocument();
    expect(row.textContent).toContain('计费 8');
    expect(row.textContent).toContain('失败 2');
    expect(within(row).getByText('失败 2')).toHaveClass('text-danger');
    expect(within(row).getAllByText('—').length).toBeGreaterThan(0);
  });
});

describe('按访问密钥 · 密钥状态', () => {
  it('密钥状态：停用/已删除/未归属/空名与缺失掩码', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        data: [
          makeAiKeyUsageRow({ keyId: 11, keyName: '停用密钥', keyStatus: 'disabled' }),
          makeAiKeyUsageRow({ keyId: 12, keyName: '删除密钥', keyStatus: 'deleted' }),
          makeAiKeyUsageRow({
            keyId: null,
            keyName: '',
            keyMask: '',
            keyStatus: 'unattributed',
            aggregateName: '历史聚合',
          }),
          makeAiKeyUsageRow({ keyId: 13, keyName: '', keyMask: '', keyStatus: 'enabled' }),
        ],
      }),
    );
    renderSection();
    const table = await screen.findByTestId('ai-keys-table');
    expect(within(rowByText(table, '停用密钥')).getByText('停用')).toBeInTheDocument();
    const deleted = rowByText(table, '删除密钥');
    expect(within(deleted).getByText('已删除')).toBeInTheDocument();
    expect(within(deleted).getByText('#12')).toBeInTheDocument();
    const unattributed = rowByText(table, '未归属（历史）');
    expect(within(unattributed).getByText('未归属')).toBeInTheDocument();
    expect(within(unattributed).getAllByText('—').length).toBeGreaterThan(0);
    expect(unattributed.textContent).not.toContain('#');
    const unnamed = rowByText(table, '未命名密钥');
    expect(within(unnamed).getAllByText('—').length).toBeGreaterThan(0);
  });
});

describe('按访问密钥 · 单位用量', () => {
  it('单位用量仅列非 0 项，title 完整拼接；全 0 显示 —', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        data: [
          makeAiKeyUsageRow({
            keyName: '单位一',
            characters: 120,
            audioSeconds: 10,
            images: 0,
            videoSeconds: 0,
            estimatedRequests: 2,
          }),
          makeAiKeyUsageRow({
            keyName: '单位二',
            characters: 0,
            audioSeconds: 0,
            images: 3,
            videoSeconds: 15,
            estimatedRequests: 0,
          }),
          makeAiKeyUsageRow({ keyName: '单位零' }),
        ],
      }),
    );
    renderSection();
    const table = await screen.findByTestId('ai-keys-table');
    const first = rowByText(table, '单位一');
    expect(first.textContent).toContain('字符 120');
    expect(first.textContent).toContain('音频 10 秒');
    expect(first.textContent).toContain('估算 2 次');
    expect(first.textContent).not.toContain('图片');
    expect(within(first).getByTitle('字符 120 · 音频 10 秒 · 估算 2 次')).toBeInTheDocument();
    const second = rowByText(table, '单位二');
    expect(second.textContent).toContain('图片 3');
    expect(second.textContent).toContain('视频 15 秒');
    expect(second.textContent).not.toContain('字符');
    expect(within(second).getByTitle('图片 3 · 视频 15 秒')).toBeInTheDocument();
    expect(within(rowByText(table, '单位零')).getAllByText('—').length).toBeGreaterThan(0);
  });
});

describe('按访问密钥 · 费用状态', () => {
  it('费用与费用状态四态、部分估算下限、未知次数与未知枚举', async () => {
    apiMocks.aiUsageKeys.mockResolvedValue(
      makeAiKeyUsage({
        data: [
          makeAiKeyUsageRow({ keyName: '完整', cost: 0.5, costStatus: 'known' }),
          makeAiKeyUsageRow({
            keyName: '部分',
            cost: 0.02,
            costStatus: 'partial',
            costUnknown: 2,
          }),
          makeAiKeyUsageRow({
            keyName: '未知费用行',
            cost: 0,
            costStatus: 'unknown',
            costUnknown: 3,
          }),
          makeAiKeyUsageRow({ keyName: '未计费密钥', cost: 0, costStatus: 'none' }),
          makeAiKeyUsageRow({ keyName: '怪状态', cost: 1, costStatus: 'mystery' }),
        ],
      }),
    );
    renderSection();
    const table = await screen.findByTestId('ai-keys-table');
    const known = rowByText(table, '完整');
    expect(within(known).getByText(formatCost(0.5))).toBeInTheDocument();
    expect(within(known).getByText('金额完整')).toBeInTheDocument();
    expect(within(known).queryByText('下限')).not.toBeInTheDocument();

    const partial = rowByText(table, '部分');
    expect(within(partial).getByText(formatCost(0.02))).toBeInTheDocument();
    expect(within(partial).getByText('下限')).toHaveClass('text-warn');
    expect(within(partial).getByText('部分估算')).toBeInTheDocument();
    expect(within(partial).getByText('未知 2 次')).toBeInTheDocument();

    const unknown = rowByText(table, '未知费用行');
    expect(within(unknown).getAllByText('费用未知').length).toBe(2);
    expect(within(unknown).getByText('未知 3 次')).toBeInTheDocument();

    const none = rowByText(table, '未计费密钥');
    expect(within(none).getByText(formatCost(0))).toBeInTheDocument();
    expect(within(none).getByText('未计费')).toBeInTheDocument();

    const mystery = rowByText(table, '怪状态');
    expect(within(mystery).getAllByText('—').length).toBeGreaterThan(0);
  });
});

describe('按访问密钥 · 导出行为', () => {
  it('导出携带 section=keys、range 与可选 aggregateId', async () => {
    const user = userEvent.setup();
    stubUrl();
    renderSection({ route: '/logs?tab=ai&keyAggregate=2', range: '7d' });
    await user.click(await screen.findByRole('button', { name: '导出按访问密钥 CSV' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageExport).toHaveBeenCalledWith({
        section: 'keys',
        range: '7d',
        aggregateId: 2,
      }),
    );
    expect(toastMocks.success).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('未选聚合时不传 aggregateId', async () => {
    const user = userEvent.setup();
    stubUrl();
    renderSection();
    await user.click(await screen.findByRole('button', { name: '导出按访问密钥 CSV' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageExport).toHaveBeenCalledWith({
        section: 'keys',
        range: '24h',
      }),
    );
    vi.unstubAllGlobals();
  });

  it('截断时 warn toast，429 显示剩余秒数', async () => {
    const user = userEvent.setup();
    stubUrl();
    apiMocks.aiUsageExport.mockResolvedValueOnce({
      blob: new Blob(['csv']),
      filename: 'x.csv',
      meta: { rows: 20_000, truncated: true },
    });
    const first = renderSection();
    await user.click(await screen.findByRole('button', { name: '导出按访问密钥 CSV' }));
    await waitFor(() =>
      expect(toastMocks.warn).toHaveBeenCalledWith('导出达到 20,000 行上限，文件只含前 20,000 行'),
    );
    first.unmount();

    apiMocks.aiUsageExport.mockRejectedValueOnce(
      new ApiError({ message: '请求过于频繁', status: 429, retryAfterSeconds: 30 }),
    );
    renderSection();
    await user.click(await screen.findByRole('button', { name: '导出按访问密钥 CSV' }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith('导出过于频繁，请 30 秒后再试'),
    );
    vi.unstubAllGlobals();
  });
});

describe('密钥用量纯模型与坏数据容错', () => {
  it('未归属行固定名称/状态/掩码，空名与缺失字段安全回退', () => {
    expect(keyUsageIdentity(makeRow({ keyStatus: 'unattributed' }))).toEqual({
      name: '未归属（历史）',
      status: '未归属',
      tone: 'info',
      mask: '—',
      idText: '',
    });
    expect(keyUsageIdentity(makeRow({ keyName: '', keyMask: '', keyId: null }))).toEqual({
      name: '未命名密钥',
      status: '启用',
      tone: 'success',
      mask: '—',
      idText: '',
    });
    expect(keyUsageIdentity(makeRow({ keyStatus: 'mystery' })).status).toBe('—');
  });

  it('单位用量顺序与全 0', () => {
    expect(
      keyUsageUnitParts(
        makeRow({
          characters: 1,
          audioSeconds: 2,
          images: 3,
          videoSeconds: 4,
          estimatedRequests: 5,
        }),
      ),
    ).toEqual(['字符 1', '音频 2 秒', '图片 3', '视频 4 秒', '估算 5 次']);
    expect(keyUsageUnitParts(makeRow())).toEqual([]);
  });

  it('parseAiKeyUsage 对空/坏响应回退安全默认', () => {
    const empty = parseAiKeyUsage({} as never);
    expect(empty.items).toEqual([]);
    expect(empty.total).toBe(0);
    expect(empty.page).toBe(1);
    expect(empty.pageSize).toBe(20);
    expect(empty.meta.totalRequests).toBeNull();
    const messy = parseAiKeyUsage({
      data: [null, 'bad', { keyId: 0, keyStatus: 'enabled', requests: 'x' }],
      pagination: { total: -1, pageSize: 0, page: -2 },
      meta: null,
    } as never);
    expect(messy.items).toHaveLength(1);
    expect(messy.items[0].keyId).toBeNull();
    expect(messy.items[0].requests).toBe(0);
    expect(messy.total).toBe(0);
    expect(messy.page).toBe(1);
    expect(messy.pageSize).toBe(20);
  });
});
