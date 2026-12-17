import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ValidationFindingsDialog } from './validation-findings-dialog';

const apiMocks = vi.hoisted(() => ({
  validateResources: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

function finding(id: number, name: string, counts: { errors?: number; warnings?: number } = {}) {
  const errors = counts.errors ?? 1;
  const warnings = counts.warnings ?? 0;
  return {
    id,
    name,
    slug: `finding-${id}`,
    kind: 'rules',
    errors,
    warnings,
    issues: [
      ...Array.from({ length: errors }, (_, index) => ({
        level: 'error' as const,
        message: `${name} 错误${index + 1}`,
      })),
      ...Array.from({ length: warnings }, (_, index) => ({
        level: 'warning' as const,
        message: `${name} 警告${index + 1}`,
      })),
    ],
  };
}

function pagePayload(page: number, total: number, pageSize = 50) {
  const start = (page - 1) * pageSize;
  const count = Math.max(0, Math.min(pageSize, total - start));
  const items = Array.from({ length: count }, (_, index) =>
    finding(start + index + 1, `资源${start + index + 1}`),
  );
  return {
    data: items,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      hasMore: start + count < total,
    },
    meta: {
      summary: {
        resources: total + 70,
        clean: 70,
        withIssues: total,
        errors: total,
        warnings: 0,
      },
    },
  };
}

function filteredPayload() {
  return {
    data: [finding(1, '规则一')],
    pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
    meta: { summary: { resources: 4, clean: 3, withIssues: 1, errors: 1, warnings: 0 } },
  };
}

function emptyPayload() {
  return {
    data: [],
    pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    meta: { summary: { resources: 0, clean: 0, withIssues: 0, errors: 0, warnings: 0 } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ValidationFindingsDialog 摘要与分页', () => {
  it(
    '顶部显示 meta.summary 全量摘要，按 pageSize=50 翻到第 5 页访问 230 条',
    async () => {
      const user = userEvent.setup();
      apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) =>
        Promise.resolve(pagePayload(Number(params.page ?? 1), 230)),
      );
      renderWithProviders(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
      const dialog = await screen.findByTestId('dialog-validation-findings');
      expect(await within(dialog).findByText('资源1')).toBeInTheDocument();
      expect(apiMocks.validateResources).toHaveBeenCalledWith(
        { page: 1, pageSize: 50 },
        expect.anything(),
      );
      expect(within(dialog).getByTestId('validation-findings-summary')).toHaveTextContent(
        '共检查 300 个资源，230 个有问题：230 个错误、0 个警告。',
      );
      expect(within(dialog).getByTestId('list-pagination').textContent).toContain(
        '共 230 个 · 第 1/5 页 · 每页 50 个',
      );
      for (let page = 2; page <= 5; page += 1) {
        await user.click(within(dialog).getByTestId('list-pagination-next'));
        expect(await within(dialog).findByText(`资源${(page - 1) * 50 + 1}`)).toBeInTheDocument();
      }
      expect(within(dialog).getByText('资源230')).toBeInTheDocument();
      expect(apiMocks.validateResources).toHaveBeenLastCalledWith(
        { page: 5, pageSize: 50 },
        expect.anything(),
      );
      expect(within(dialog).getByTestId('list-pagination-next')).toBeDisabled();
    },
    30_000,
  );
});

describe('ValidationFindingsDialog 搜索', () => {
  it('搜索防抖后带 q 请求并回到第 1 页，摘要随 q 更新', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
      if (params.q === '规则') return Promise.resolve(filteredPayload());
      return Promise.resolve(pagePayload(Number(params.page ?? 1), 120));
    });
    renderWithProviders(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
    const dialog = await screen.findByTestId('dialog-validation-findings');
    await within(dialog).findByText('资源1');
    await user.click(within(dialog).getByTestId('list-pagination-next'));
    expect(await within(dialog).findByText('资源51')).toBeInTheDocument();
    const search = within(dialog).getByRole('searchbox', { name: '搜索问题资源' });
    expect(search.closest('div')?.className).toContain('max-w-[320px]');
    expect(search.closest('div')?.className).toContain('max-md:max-w-none');
    await user.type(search, '规则');
    await waitFor(() =>
      expect(apiMocks.validateResources).toHaveBeenCalledWith(
        { page: 1, pageSize: 50, q: '规则' },
        expect.anything(),
      ),
    );
    expect(await within(dialog).findByText('规则一')).toBeInTheDocument();
    expect(within(dialog).getByTestId('validation-findings-summary')).toHaveTextContent(
      '共检查 4 个资源，1 个有问题：1 个错误、0 个警告。',
    );
    expect(within(dialog).getByTestId('validation-findings-summary').textContent).not.toContain(
      '已',
    );
  });
});

describe('ValidationFindingsDialog 行内容', () => {
  it('显示错误/警告计数图标与前缀，保持错误在前警告在后', async () => {
    apiMocks.validateResources.mockResolvedValueOnce({
      data: [finding(1, '混合', { errors: 2, warnings: 1 })],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 1, clean: 0, withIssues: 1, errors: 2, warnings: 1 } },
    });
    renderWithProviders(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
    const row = await screen.findByTestId('validation-finding-item');
    expect(within(row).getByText('混合')).toBeInTheDocument();
    expect(within(row).getByText('rules')).toBeInTheDocument();
    expect(within(row).getByText('2 错误')).toBeInTheDocument();
    expect(within(row).getByText('1 警告')).toBeInTheDocument();
    const text = row.textContent ?? '';
    expect(text).toContain('错误：混合 错误1');
    expect(text).toContain('错误：混合 错误2');
    expect(text).toContain('警告：混合 警告1');
    expect(text.indexOf('错误：混合 错误1')).toBeLessThan(text.indexOf('警告：混合 警告1'));
    expect(row.querySelectorAll('svg').length).toBeGreaterThanOrEqual(4);
  });
});

describe('ValidationFindingsDialog 空态、加载与错误', () => {
  it('搜索无结果显示空态与搜索说明；无搜索词时无说明', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
      if (params.q === '不存在') return Promise.resolve(emptyPayload());
      return Promise.resolve(pagePayload(1, 2));
    });
    renderWithProviders(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
    const dialog = await screen.findByTestId('dialog-validation-findings');
    await within(dialog).findByText('资源1');
    await user.type(within(dialog).getByRole('searchbox', { name: '搜索问题资源' }), '不存在');
    expect(await within(dialog).findByText('没有问题资源。')).toBeInTheDocument();
    expect(within(dialog).getByText('换个关键词或清空搜索。')).toBeInTheDocument();
  });

  it('无搜索词的空结果显示空态但不显示搜索说明', async () => {
    apiMocks.validateResources.mockResolvedValueOnce(emptyPayload());
    renderWithProviders(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
    const dialog = await screen.findByTestId('dialog-validation-findings');
    expect(await within(dialog).findByText('没有问题资源。')).toBeInTheDocument();
    expect(within(dialog).queryByText('换个关键词或清空搜索。')).toBeNull();
  });

  it('首次加载显示加载状态', async () => {
    apiMocks.validateResources.mockReturnValueOnce(new Promise(() => {}));
    renderWithProviders(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
    const dialog = await screen.findByTestId('dialog-validation-findings');
    expect(within(dialog).getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(within(dialog).getByText('正在加载问题资源')).toBeInTheDocument();
  });

  it('加载失败可通过重试恢复', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources
      .mockRejectedValueOnce(new Error('接口不可用'))
      .mockResolvedValueOnce(pagePayload(1, 2));
    renderWithProviders(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
    const dialog = await screen.findByTestId('dialog-validation-findings');
    expect(await within(dialog).findByText('接口不可用')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '重试' }));
    expect(await within(dialog).findByText('资源1')).toBeInTheDocument();
  });
});

describe('ValidationFindingsDialog 关闭重开', () => {
  it('关闭后重新打开重置搜索词与页码', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
      if (params.q === '规则') return Promise.resolve(filteredPayload());
      return Promise.resolve(pagePayload(Number(params.page ?? 1), 120));
    });
    const { rerender } = renderWithProviders(
      <ValidationFindingsDialog open onOpenChange={vi.fn()} />,
    );
    const dialog = await screen.findByTestId('dialog-validation-findings');
    await within(dialog).findByText('资源1');
    await user.click(within(dialog).getByTestId('list-pagination-next'));
    await within(dialog).findByText('资源51');
    await user.type(within(dialog).getByRole('searchbox', { name: '搜索问题资源' }), '规则');
    expect(await within(dialog).findByText('规则一')).toBeInTheDocument();
    rerender(<ValidationFindingsDialog open={false} onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('dialog-validation-findings')).toBeNull());
    rerender(<ValidationFindingsDialog open onOpenChange={vi.fn()} />);
    const reopened = await screen.findByTestId('dialog-validation-findings');
    expect(within(reopened).getByRole('searchbox', { name: '搜索问题资源' })).toHaveValue('');
    expect(within(reopened).getByTestId('list-pagination').textContent).toContain('第 1/3 页');
  });
});
