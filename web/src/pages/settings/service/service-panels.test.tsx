import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/errors';
import { renderWithProviders } from '@/test/utils';
import { makeSettings, makeSettingsResponse } from '../settings-fixtures';
import { PublicBasePanel } from './public-base-panel';
import { RetentionPanel } from './retention-panel';
import { ValidationPanel } from './validation-panel';
import { readValidationView, validatedStatus, validationResultText } from './validation-model';

const apiMocks = vi.hoisted(() => ({
  saveSettings: vi.fn(),
  validateResources: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

describe('对外地址面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.saveSettings.mockResolvedValue(
      makeSettingsResponse({ publicBaseUrl: 'https://new.example.com' }),
    );
  });

  it('拒绝非法地址且不请求接口', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
    const input = screen.getByTestId('field-public-base-url');
    await user.clear(input);
    await user.type(input, 'ftp://bad.example.com');
    await user.click(screen.getByTestId('action-save-public-base'));

    expect(await screen.findByText(/请填写完整的 http\(s\) 地址/)).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
  });

  it('修改地址需二次确认并保存，页面底部使用同一响应', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
    const input = screen.getByTestId('field-public-base-url');
    await user.clear(input);
    await user.type(input, 'https://new.example.com');
    await user.click(screen.getByTestId('action-save-public-base'));

    expect(await screen.findByText('修改对外地址？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认修改' }));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({
        publicBaseUrl: 'https://new.example.com',
      }),
    );
    expect(await screen.findByTestId('public-base-note')).toHaveTextContent(
      '已保存，新的公开链接将使用该地址',
    );
    expect(queryClient.getQueryData(['settings'])).toBeTruthy();
  });
});

describe('对外地址面板·错误映射', () => {
  it('后端 invalid_public_base_url 映射为字段错误', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockRejectedValueOnce(
      new ApiError({
        message: 'invalid public base url',
        status: 400,
        code: 'invalid_public_base_url',
      }),
    );
    renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
    const input = screen.getByTestId('field-public-base-url');
    await user.clear(input);
    await user.type(input, 'https://new.example.com');
    await user.click(screen.getByTestId('action-save-public-base'));
    await user.click(await screen.findByRole('button', { name: '确认修改' }));

    expect(await screen.findByTestId('public-base-note')).toHaveTextContent(
      '请填写完整的 http(s) 地址',
    );
  });
});

it('订阅示例使用无后缀 /sub/example，不再显示 .yaml', () => {
  renderWithProviders(<PublicBasePanel data={makeSettingsResponse()} />);
  expect(screen.getByText('订阅示例：https://subdeck.example.com/sub/example')).toBeInTheDocument();
  expect(screen.queryByText(/\.yaml/)).toBeNull();
});

function settingsWithCleanup(
  overrides: Parameters<typeof makeSettingsResponse>[0],
  cleanup: { status: 'done' | 'failed'; deleted: number; error?: string },
) {
  const base = makeSettingsResponse(overrides);
  return { ...base, data: { ...base.data, retentionCleanup: cleanup } };
}

async function enterRetention(
  user: ReturnType<typeof userEvent.setup>,
  values: { count?: string; days?: string },
) {
  if (values.count !== undefined) {
    await user.clear(screen.getByTestId('field-retention-count'));
    await user.type(screen.getByTestId('field-retention-count'), values.count);
  }
  if (values.days !== undefined) {
    await user.clear(screen.getByTestId('field-retention-days'));
    await user.type(screen.getByTestId('field-retention-days'), values.days);
  }
}

describe('版本保留策略·保存与清理结果', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('降低保留值需危险确认后才保存，并展示新确认文案与清理结果', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(
      settingsWithCleanup(
        { versionRetentionCount: 20, versionRetentionDays: 100 },
        { status: 'done', deleted: 3 },
      ),
    );
    renderWithProviders(<RetentionPanel settings={makeSettings()} />);
    expect(screen.getByText('每资源与聚合版本保留策略')).toBeInTheDocument();
    await enterRetention(user, { count: '20', days: '100' });
    await user.click(screen.getByTestId('action-save-retention'));

    expect(await screen.findByText('保存保留策略')).toBeInTheDocument();
    expect(
      screen.getByText(
        '保存后立即按新策略清理一次旧版本；超出保留数量或天数的版本会被删除且无法恢复（每个资源与聚合至少保留最新 1 个版本）。继续保存？',
      ),
    ).toBeInTheDocument();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '保存并清理' }));
    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({
        versionRetentionCount: 20,
        versionRetentionDays: 100,
      }),
    );
    expect(await screen.findByText('保存成功，清理 3 个旧版本。')).toBeInTheDocument();
    expect(toastMocks.success).toHaveBeenCalledWith('版本保留策略保存成功');
  });

  it('清理 0 个旧版本显示无超出文案', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(
      settingsWithCleanup(
        { versionRetentionCount: 60, versionRetentionDays: 180 },
        { status: 'done', deleted: 0 },
      ),
    );
    renderWithProviders(<RetentionPanel settings={makeSettings()} />);
    await enterRetention(user, { count: '60' });
    await user.click(screen.getByTestId('action-save-retention'));
    expect(await screen.findByText('保存成功，没有超出保留策略的旧版本。')).toBeInTheDocument();
  });
});

describe('版本保留策略·清理失败与错误', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('清理失败显示告警块，重试清理同值触发并可恢复成功', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings
      .mockResolvedValueOnce(
        settingsWithCleanup(
          { versionRetentionDays: 60 },
          { status: 'failed', deleted: 0, error: '清理旧版本失败，请稍后重试' },
        ),
      )
      .mockResolvedValueOnce(
        settingsWithCleanup({ versionRetentionDays: 60 }, { status: 'done', deleted: 2 }),
      );
    renderWithProviders(<RetentionPanel settings={makeSettings()} />);
    await enterRetention(user, { days: '60' });
    await user.click(screen.getByTestId('action-save-retention'));
    await user.click(await screen.findByRole('button', { name: '保存并清理' }));

    expect(await screen.findByText('保留策略保存成功，旧版本清理失败')).toBeInTheDocument();
    expect(
      screen.getByText('清理旧版本失败，请稍后重试。可点「重试清理」，或等下次定时清理。'),
    ).toBeInTheDocument();
    await user.click(screen.getByTestId('action-retry-retention-cleanup'));
    await waitFor(() => expect(apiMocks.saveSettings).toHaveBeenCalledTimes(2));
    expect(apiMocks.saveSettings).toHaveBeenLastCalledWith({
      versionRetentionCount: 50,
      versionRetentionDays: 60,
    });
    expect(await screen.findByText('保存成功，清理 2 个旧版本。')).toBeInTheDocument();
    expect(screen.queryByText('保留策略保存成功，旧版本清理失败')).toBeNull();
  });

  it('恢复默认提示与保存失败保留输入', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockRejectedValueOnce(new ApiError({ message: '保存失败', status: 500 }));
    renderWithProviders(<RetentionPanel settings={makeSettings()} />);
    await enterRetention(user, { count: '30' });
    await user.click(screen.getByTestId('action-save-retention'));
    await user.click(await screen.findByRole('button', { name: '保存并清理' }));
    expect(await screen.findByText('保存失败')).toBeInTheDocument();
    expect(screen.getByTestId('field-retention-count')).toHaveValue(30);
    await user.click(screen.getByTestId('action-reset-retention'));
    expect(screen.getByText('恢复默认值，点击保存后生效。')).toBeInTheDocument();
  });
});

describe('资源校验面板·运行与错误', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('资源校验展示进行中、通过/问题与错误状态，文案不带「已」', async () => {
    const user = userEvent.setup();
    let resolveValidation: (value: unknown) => void = () => {};
    apiMocks.validateResources.mockImplementationOnce(
      () => new Promise((resolve) => (resolveValidation = resolve)),
    );
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('正在校验全部资源…')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenCalledWith({ page: 1, pageSize: 50 });

    resolveValidation({
      data: [
        {
          id: 1,
          name: '测试资源',
          slug: 'test',
          kind: 'rule',
          errors: 1,
          warnings: 0,
          issues: [{ level: 'error', message: '格式不合法' }],
        },
      ],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 1, clean: 0, withIssues: 1, errors: 1, warnings: 0 } },
    });
    expect(await screen.findByText('测试资源')).toBeInTheDocument();
    expect(screen.getByText('格式不合法')).toBeInTheDocument();
    expect(screen.getByTestId('validation-summary')).toHaveTextContent(
      '共检查 1 个资源，1 个有问题：1 个错误、0 个警告。',
    );
    expect(screen.getByTestId('validation-summary').textContent).not.toContain('已');

    apiMocks.validateResources.mockRejectedValueOnce(new Error('接口不可用'));
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText(/校验失败：接口不可用/)).toBeInTheDocument();
  });
});

describe('资源校验面板·分页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('校验结果按服务端分页；翻页请求 page/pageSize=50 并保留全量 summary 文案', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources
      .mockResolvedValueOnce({
        data: [
          {
            id: 1,
            name: '第一页资源',
            slug: 'p1',
            kind: 'raw',
            errors: 1,
            warnings: 0,
            issues: [{ level: 'error', message: '第一页问题' }],
          },
        ],
        pagination: { page: 1, pageSize: 50, total: 120, totalPages: 3, hasMore: true },
        meta: {
          summary: { resources: 300, clean: 180, withIssues: 120, errors: 150, warnings: 4 },
        },
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: 2,
            name: '第二页资源',
            slug: 'p2',
            kind: 'raw',
            errors: 0,
            warnings: 1,
            issues: [{ level: 'warning', message: '第二页问题' }],
          },
        ],
        pagination: { page: 2, pageSize: 50, total: 120, totalPages: 3, hasMore: true },
        meta: {
          summary: { resources: 300, clean: 180, withIssues: 120, errors: 150, warnings: 4 },
        },
      });
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('第一页资源')).toBeInTheDocument();
    expect(screen.getByTestId('validation-summary')).toHaveTextContent(
      '共检查 300 个资源，120 个有问题：150 个错误、4 个警告。',
    );
    const pagination = screen.getByTestId('list-pagination');
    expect(pagination.textContent).toContain('共 120 个 · 第 1/3 页 · 每页 50 个');
    expect(screen.getByTestId('list-pagination-prev')).toBeDisabled();

    await user.click(screen.getByTestId('list-pagination-next'));
    expect(await screen.findByText('第二页资源')).toBeInTheDocument();
    expect(screen.getByText('第二页问题')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenLastCalledWith({ page: 2, pageSize: 50 });
    expect(screen.getByTestId('validation-summary')).toHaveTextContent('共检查 300 个资源');
  });
});

describe('资源校验面板·无问题', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未发现问题时的结果文案与无问题空结果', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockResolvedValueOnce({
      data: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 5, clean: 5, withIssues: 0, errors: 0, warnings: 0 } },
    });
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    const summary = await screen.findByTestId('validation-summary');
    expect(summary).toHaveTextContent('共检查 5 个资源，未发现问题。');
    expect(summary.textContent).not.toContain('已');
    expect(screen.getByText('没有问题资源。')).toBeInTheDocument();
    expect(screen.queryByText('换个关键词或清空搜索。')).toBeNull();
    expect(screen.queryByTestId('list-pagination')).toBeNull();
  });
});

describe('校验结果模型', () => {
  it('validationResultText 使用 02 §2.3 文案且不带「已」', () => {
    const base = {
      data: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 3, clean: 3, withIssues: 0, errors: 0, warnings: 0 } },
    };
    expect(validationResultText(readValidationView(base))).toBe('共检查 3 个资源，未发现问题。');
    expect(
      validationResultText(
        readValidationView({
          ...base,
          meta: { summary: { resources: 3, clean: 1, withIssues: 2, errors: 1, warnings: 2 } },
        }),
      ),
    ).toBe('共检查 3 个资源，2 个有问题：1 个错误、2 个警告。');
  });

  it('缺少 pagination 时兼容回退 totalPages=1/total=items.length', () => {
    const legacy = {
      data: [{ id: 1, name: 'A', slug: 'a', kind: 'raw', errors: 0, warnings: 0, issues: [] }],
      meta: { summary: { resources: 1, clean: 1, withIssues: 0, errors: 0, warnings: 0 } },
    } as unknown as Parameters<typeof readValidationView>[0];
    const view = readValidationView(legacy);
    expect(view.pagination).toEqual({ page: 1, pageSize: 50, total: 1, totalPages: 1 });
  });
});

describe('校验结果模型·仅警告与通过', () => {
  it('仅警告资源计为 problems，不显示通过', () => {
    const view = readValidationView({
      data: [
        {
          id: 1,
          name: 'W',
          slug: 'w',
          kind: 'raw',
          errors: 0,
          warnings: 1,
          issues: [{ level: 'warning', message: '可优化' }],
        },
      ],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 2, clean: 1, withIssues: 1, errors: 0, warnings: 1 } },
    });
    expect(view.summary.withIssues).toBe(1);
    expect(view.items[0].warnings).toBe(1);
    expect(view.items[0].issues[0].level).toBe('warning');
    expect(validatedStatus(view)).toBe('problems');
    expect(validationResultText(view)).toBe('共检查 2 个资源，1 个有问题：0 个错误、1 个警告。');
    expect(validationResultText(view)).not.toContain('已');
  });

  it('无问题的视图仍为 passed', () => {
    const view = readValidationView({
      data: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 2, clean: 2, withIssues: 0, errors: 0, warnings: 0 } },
    });
    expect(validatedStatus(view)).toBe('passed');
    expect(validationResultText(view)).toBe('共检查 2 个资源，未发现问题。');
  });
});

function validationPage(page: number, opts: { total?: number; q?: string } = {}) {
  const total = opts.total ?? 230;
  const start = (page - 1) * 50;
  const count = Math.max(0, Math.min(50, total - start));
  const items = Array.from({ length: count }, (_, index) => ({
    id: start + index + 1,
    name: opts.q ? `${opts.q}资源${index + 1}` : `资源${start + index + 1}`,
    slug: `s-${start + index + 1}`,
    kind: 'raw',
    errors: 1,
    warnings: 0,
    issues: [{ level: 'error' as const, message: `问题${start + index + 1}` }],
  }));
  return {
    data: items,
    pagination: {
      page,
      pageSize: 50,
      total,
      totalPages: Math.max(1, Math.ceil(total / 50)),
      hasMore: start + count < total,
    },
    meta: {
      summary: {
        resources: 300,
        clean: 300 - total,
        withIssues: total,
        errors: total,
        warnings: 0,
      },
    },
  };
}

describe('资源校验面板·仅警告与问题行展示', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('仅警告资源显示存在问题、警告计数与「警告：」前缀图标', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockResolvedValueOnce({
      data: [
        {
          id: 1,
          name: '警告资源',
          slug: 'w',
          kind: 'raw',
          errors: 0,
          warnings: 1,
          issues: [{ level: 'warning', message: '可优化' }],
        },
      ],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 1, clean: 0, withIssues: 1, errors: 0, warnings: 1 } },
    });
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('存在问题')).toBeInTheDocument();
    expect(screen.queryByText('通过')).toBeNull();
    const item = await screen.findByTestId('validation-item');
    expect(item.textContent).toContain('警告：可优化');
    expect(within(item).getByText('可优化')).toBeInTheDocument();
    expect(item.textContent).toContain('1 警告');
    expect(item.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('validation-summary')).toHaveTextContent(
      '共检查 1 个资源，1 个有问题：0 个错误、1 个警告。',
    );
  });
});

describe('资源校验面板·搜索与 230 条分页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('搜索防抖后按 q 从第 1 页请求，摘要取 meta.summary', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
      if (params.q === '规则') {
        return Promise.resolve({
          data: [
            {
              id: 1,
              name: '规则一',
              slug: 'r1',
              kind: 'raw',
              errors: 1,
              warnings: 0,
              issues: [{ level: 'error', message: '规则问题' }],
            },
          ],
          pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
          meta: { summary: { resources: 4, clean: 3, withIssues: 1, errors: 1, warnings: 0 } },
        });
      }
      return Promise.resolve(validationPage(Number(params.page ?? 1)));
    });
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('资源1')).toBeInTheDocument();
    expect(screen.getByTestId('list-pagination').textContent).toContain(
      '共 230 个 · 第 1/5 页 · 每页 50 个',
    );
    await user.click(screen.getByTestId('list-pagination-next'));
    expect(await screen.findByText('资源51')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenLastCalledWith({ page: 2, pageSize: 50 });
    const search = screen.getByRole('searchbox', { name: '搜索问题资源' });
    expect(search.closest('div')?.className).toContain('max-md:max-w-none');
    await user.type(search, '规则');
    await waitFor(() =>
      expect(apiMocks.validateResources).toHaveBeenCalledWith({
        page: 1,
        pageSize: 50,
        q: '规则',
      }),
    );
    expect(await screen.findByText('规则一')).toBeInTheDocument();
    expect(screen.getByTestId('validation-summary')).toHaveTextContent(
      '共检查 4 个资源，1 个有问题：1 个错误、0 个警告。',
    );
    expect(screen.getByTestId('list-pagination').textContent).toContain('共 1 个');
  });
});

describe('资源校验面板·230 条分页', () => {
  it('230 条问题资源可翻到第 5 页访问全部', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) =>
      Promise.resolve(validationPage(Number(params.page ?? 1))),
    );
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('资源1')).toBeInTheDocument();
    for (let page = 2; page <= 5; page += 1) {
      await user.click(screen.getByTestId('list-pagination-next'));
      expect(await screen.findByText(`资源${(page - 1) * 50 + 1}`)).toBeInTheDocument();
    }
    expect(screen.getByText('资源230')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenLastCalledWith({ page: 5, pageSize: 50 });
    expect(screen.getByTestId('list-pagination-next')).toBeDisabled();
  });
});

describe('资源校验面板·空态与错误重试', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('搜索无结果显示空态与搜索说明', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
      if (params.q === '不存在') {
        return Promise.resolve({
          data: [],
          pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
          meta: { summary: { resources: 0, clean: 0, withIssues: 0, errors: 0, warnings: 0 } },
        });
      }
      return Promise.resolve(validationPage(1));
    });
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('资源1')).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: '搜索问题资源' }), '不存在');
    expect(await screen.findByText('没有问题资源。')).toBeInTheDocument();
    expect(screen.getByText('换个关键词或清空搜索。')).toBeInTheDocument();
    expect(screen.queryByTestId('list-pagination')).toBeNull();
  });

  it('校验失败保留搜索词，重试按 q 重新请求', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources
      .mockResolvedValueOnce(validationPage(1))
      .mockRejectedValueOnce(new Error('接口不可用'))
      .mockResolvedValueOnce(validationPage(1, { total: 1, q: '规则' }));
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('资源1')).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: '搜索问题资源' }), '规则');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('校验失败：接口不可用');
    expect(apiMocks.validateResources).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: 50,
      q: '规则',
    });
    await user.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('规则资源1')).toBeInTheDocument();
    expect(apiMocks.validateResources).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: 50,
      q: '规则',
    });
  });
});

describe('资源校验面板·校验中状态', () => {
  it('校验中显示 LoadingState 状态', async () => {
    const user = userEvent.setup();
    apiMocks.validateResources.mockReturnValueOnce(new Promise(() => {}));
    renderWithProviders(<ValidationPanel />);
    await user.click(screen.getByTestId('action-run-validation'));
    expect(await screen.findByText('正在校验全部资源…')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  });
});

describe('校验结果模型·消息清洗', () => {
  it('settings 校验面板同样清洗控制字符、限长并保留括号文本', () => {
    const control = String.fromCharCode(0, 0x85, 0x2028);
    const view = readValidationView({
      data: [
        {
          id: 1,
          name: 'A',
          slug: 'a',
          kind: 'raw',
          errors: 1,
          warnings: 0,
          issues: [
            { level: 'error', message: `字段「x」[a]${control}${'尾'.repeat(260)}` },
            { level: 'warning', message: '  控制\u0007字符  ' },
          ],
        },
      ],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
      meta: { summary: { resources: 1, clean: 0, withIssues: 1, errors: 1, warnings: 1 } },
    });
    const first = String(view.items[0].issues[0].message);
    expect(first).toContain('字段「x」[a]');
    expect(Array.from(first).length).toBe(200);
    // eslint-disable-next-line no-control-regex -- 断言展示消息不含控制字符
    expect(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(first)).toBe(false);
    expect(view.items[0].issues[1].message).toBe('控制字符');
  });
});
