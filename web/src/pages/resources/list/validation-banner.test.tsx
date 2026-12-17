import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ValidationBanner } from './validation-banner';

const apiMocks = vi.hoisted(() => ({
  validateResources: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

function finding(id: number, name: string) {
  return {
    id,
    name,
    slug: `finding-${id}`,
    kind: 'rules',
    errors: 1,
    warnings: 0,
    issues: [{ level: 'error' as const, message: `${name} 问题` }],
  };
}

function previewPayload(withIssues: number, count = Math.min(5, withIssues)) {
  const items = Array.from({ length: count }, (_, index) => finding(index + 1, `资源${index + 1}`));
  return {
    data: items,
    pagination: {
      page: 1,
      pageSize: 5,
      total: withIssues,
      totalPages: Math.max(1, Math.ceil(withIssues / 5)),
      hasMore: withIssues > 5,
    },
    meta: {
      summary: {
        resources: 20,
        clean: 20 - withIssues,
        withIssues,
        errors: withIssues,
        warnings: 0,
      },
    },
  };
}

function dialogPayload(page: number, total = 60, itemCount = 2) {
  const items = Array.from({ length: itemCount }, (_, index) =>
    finding((page - 1) * 50 + index + 1, `第${page}页资源${index + 1}`),
  );
  return {
    data: items,
    pagination: {
      page,
      pageSize: 50,
      total,
      totalPages: Math.max(1, Math.ceil(total / 50)),
      hasMore: page * 50 < total,
    },
    meta: {
      summary: {
        resources: 100,
        clean: 100 - total,
        withIssues: total,
        errors: total,
        warnings: 0,
      },
    },
  };
}

function mockFindingsApi(): void {
  apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
    if (params.pageSize === 5) return Promise.resolve(previewPayload(8));
    const page = typeof params.page === 'number' ? params.page : 1;
    const q = typeof params.q === 'string' ? params.q : '';
    if (q === '不存在') {
      return Promise.resolve({
        data: [],
        pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
        meta: { summary: { resources: 0, clean: 0, withIssues: 0, errors: 0, warnings: 0 } },
      });
    }
    return Promise.resolve(dialogPayload(page));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ValidationBanner 预览与查看全部', () => {
  it('请求服务端前 5 条；超过 5 条显示总数与查看全部按钮', async () => {
    apiMocks.validateResources.mockResolvedValue(previewPayload(8));
    renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('8 个资源有问题')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenCalledWith({ pageSize: 5 }, expect.anything());
    const banner = screen.getByTestId('validation-banner');
    expect(banner.textContent).toContain('查看问题资源（前 5 条，共 8 条）');
    expect(within(banner).getAllByText(/资源\d+ 问题/)).toHaveLength(5);
    expect(screen.getByTestId('action-view-all-validation')).toBeInTheDocument();
  });

  it('不超过 5 条时不显示查看全部按钮，只在 details 列出全部', async () => {
    apiMocks.validateResources.mockResolvedValue(previewPayload(2));
    renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('2 个资源有问题')).toBeInTheDocument();
    expect(screen.queryByTestId('action-view-all-validation')).toBeNull();
    expect(screen.queryByText(/前 5 条/)).toBeNull();
    expect(screen.getByTestId('validation-details').textContent).toContain(
      '查看问题资源（共 2 条）',
    );
    expect(screen.getAllByText(/问题$/).length).toBeGreaterThanOrEqual(2);
  });

  it('无问题、加载与失败状态保持既有文案', async () => {
    apiMocks.validateResources.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 4, clean: 4, withIssues: 0, errors: 0, warnings: 0 } },
    });
    const clean = renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('资源格式校验 · 全部通过')).toBeInTheDocument();
    clean.unmount();

    apiMocks.validateResources.mockReturnValue(new Promise(() => {}));
    const loading = renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('资源格式校验 · 校验中…')).toBeInTheDocument();
    loading.unmount();

    apiMocks.validateResources.mockRejectedValueOnce(new Error('校验接口不可用'));
    renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('资源格式校验 · 校验失败')).toBeInTheDocument();
    expect(screen.getByText('校验接口不可用')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});

describe('ValidationBanner 仅警告展示', () => {
  it('仅警告时显示发现问题与错误/警告计数，不显示全部通过', async () => {
    apiMocks.validateResources.mockResolvedValue({
      data: [
        {
          id: 1,
          name: '仅警告资源',
          slug: 'warn-only',
          kind: 'rules',
          errors: 0,
          warnings: 2,
          issues: [
            { level: 'warning', message: '可优化' },
            { level: 'warning', message: '兼容提示' },
          ],
        },
      ],
      pagination: { page: 1, pageSize: 5, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 2, clean: 1, withIssues: 1, errors: 0, warnings: 2 } },
    });
    renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('资源格式校验 · 发现问题')).toBeInTheDocument();
    expect(screen.queryByText('资源格式校验 · 全部通过')).toBeNull();
    expect(screen.getByText('1 个资源有问题')).toBeInTheDocument();
    expect(screen.getByText('0 个错误')).toBeInTheDocument();
    expect(screen.getByText('2 个警告')).toBeInTheDocument();
    const preview = screen.getByTestId('validation-findings-preview');
    expect(preview.textContent).toContain('警告：可优化');
    expect(preview.textContent).not.toContain('错误：');
    expect(within(preview).getByText('可优化')).toBeInTheDocument();
  });
});

describe('ValidationBanner 错误与警告预览', () => {
  it('预览只展示首条错误与首条警告，带前缀与图标', async () => {
    apiMocks.validateResources.mockResolvedValue({
      data: [
        {
          id: 1,
          name: '混合资源',
          slug: 'mixed',
          kind: 'tvbox',
          errors: 2,
          warnings: 2,
          issues: [
            { level: 'error', message: '首个错误' },
            { level: 'error', message: '第二个错误' },
            { level: 'warning', message: '首个警告' },
            { level: 'warning', message: '第二个警告' },
          ],
        },
      ],
      pagination: { page: 1, pageSize: 5, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 1, clean: 0, withIssues: 1, errors: 2, warnings: 2 } },
    });
    renderWithProviders(<ValidationBanner />);
    const preview = await screen.findByTestId('validation-findings-preview');
    expect(preview.textContent).toContain('错误：首个错误');
    expect(preview.textContent).toContain('警告：首个警告');
    expect(preview.textContent).not.toContain('第二个错误');
    expect(preview.textContent).not.toContain('第二个警告');
    expect(preview.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);
  });

  it('摘要与截断基于 meta.summary，不按当前页条目推算', async () => {
    apiMocks.validateResources.mockResolvedValue({
      data: [finding(1, '资源1')],
      pagination: { page: 1, pageSize: 5, total: 9, totalPages: 2, hasMore: true },
      meta: { summary: { resources: 12, clean: 3, withIssues: 9, errors: 9, warnings: 0 } },
    });
    renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('9 个资源有问题')).toBeInTheDocument();
    const banner = screen.getByTestId('validation-banner');
    expect(banner.textContent).toContain('查看问题资源（前 5 条，共 9 条）');
    expect(within(banner).getAllByText(/资源1 问题/)).toHaveLength(1);
    expect(screen.getByTestId('action-view-all-validation')).toBeInTheDocument();
  });
});

describe('ValidationBanner 加载、重试与 aria-busy', () => {
  it('加载时标记 aria-busy，失败文案在 alert 中且可重试恢复', async () => {
    const user = userEvent.setup();
    let resolveFirst: (value: unknown) => void = () => {};
    apiMocks.validateResources.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirst = resolve)),
    );
    renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('资源格式校验 · 校验中…')).toBeInTheDocument();
    expect(screen.getByTestId('validation-banner')).toHaveAttribute('aria-busy', 'true');
    resolveFirst({
      data: [],
      pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 1, clean: 1, withIssues: 0, errors: 0, warnings: 0 } },
    });
    expect(await screen.findByText('1 个资源全部通过')).toBeInTheDocument();
    expect(screen.getByTestId('validation-banner')).toHaveAttribute('aria-busy', 'false');

    apiMocks.validateResources.mockRejectedValueOnce(new Error('校验失败原因'));
    await user.click(screen.getByTestId('action-run-validation'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('校验失败原因');
    expect(alert.className).toContain('truncate');
    apiMocks.validateResources.mockResolvedValueOnce({
      data: [],
      pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 2, clean: 2, withIssues: 0, errors: 0, warnings: 0 } },
    });
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('2 个资源全部通过')).toBeInTheDocument();
  });

  it('无问题时不渲染问题列表', async () => {
    apiMocks.validateResources.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 5, clean: 5, withIssues: 0, errors: 0, warnings: 0 } },
    });
    renderWithProviders(<ValidationBanner />);
    expect(await screen.findByText('5 个资源全部通过')).toBeInTheDocument();
    expect(screen.queryByTestId('validation-findings-preview')).toBeNull();
    expect(screen.queryByTestId('validation-details')).toBeNull();
  });
});

describe('ValidationFindingsDialog 全部问题分页', () => {
  it('打开弹窗按 pageSize=50 请求，分页控件可翻页并可关闭', async () => {
    const user = userEvent.setup();
    mockFindingsApi();
    renderWithProviders(<ValidationBanner />);
    await screen.findByTestId('action-view-all-validation');
    await user.click(screen.getByTestId('action-view-all-validation'));

    const dialog = await screen.findByTestId('dialog-validation-findings');
    expect(await within(dialog).findByText('第1页资源1')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenCalledWith(
      { page: 1, pageSize: 50 },
      expect.anything(),
    );
    const pagination = within(dialog).getByTestId('list-pagination');
    expect(pagination.textContent).toContain('共 60 个 · 第 1/2 页 · 每页 50 个');
    expect(within(dialog).getByTestId('list-pagination-prev')).toBeDisabled();

    await user.click(within(dialog).getByTestId('list-pagination-next'));
    expect(await within(dialog).findByText('第2页资源1')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenCalledWith(
      { page: 2, pageSize: 50 },
      expect.anything(),
    );
    expect(within(dialog).getByTestId('list-pagination-next')).toBeDisabled();

    // 搜索走服务端 q 并重置 page=1；空结果显示「没有问题资源。」
    const search = within(dialog).getByRole('searchbox', { name: '搜索问题资源' });
    await user.type(search, '不存在');
    expect(await within(dialog).findByText('没有问题资源。')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenCalledWith(
      { page: 1, pageSize: 50, q: '不存在' },
      expect.anything(),
    );

    const closeButtons = within(dialog).getAllByRole('button', { name: '关闭' });
    await user.click(closeButtons[closeButtons.length - 1]);
    await waitFor(() => expect(screen.queryByTestId('dialog-validation-findings')).toBeNull());
  });
});

describe('ValidationFindingsDialog 失败重试', () => {
  it('弹窗加载失败可重试', async () => {
    const user = userEvent.setup();
    let dialogCalls = 0;
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
      if (params.pageSize === 5) return Promise.resolve(previewPayload(8));
      dialogCalls += 1;
      if (dialogCalls === 1) return Promise.reject(new Error('接口不可用'));
      return Promise.resolve(dialogPayload(1));
    });
    renderWithProviders(<ValidationBanner />);
    await screen.findByTestId('action-view-all-validation');
    await user.click(screen.getByTestId('action-view-all-validation'));
    const dialog = await screen.findByTestId('dialog-validation-findings');
    expect(await within(dialog).findByText('接口不可用')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '重试' }));
    expect(await within(dialog).findByText('第1页资源1')).toBeInTheDocument();
  });
});
