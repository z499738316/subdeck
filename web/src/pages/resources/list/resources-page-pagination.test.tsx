import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import ResourcesPage from '@/pages/resources/resources-page';
import { renderWithProviders } from '@/test/utils';

const apiMocks = vi.hoisted(() => ({
  resources: vi.fn(),
  settings: vi.fn(),
  subscriptionChecks: vi.fn(),
  validateResources: vi.fn(),
  mcpServers: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
}

function group(total: number, enabled: number, disabled: number, thirdParty: number) {
  return { total, enabled, disabled, thirdParty };
}

function statsOf(partial: Record<string, unknown> = {}) {
  return {
    total: 0,
    enabled: 0,
    disabled: 0,
    thirdParty: 0,
    kinds: {
      rules: 0,
      tvbox_json: 0,
      legado_book_source: 0,
      opml: 0,
      raw: 0,
      ai_model: 0,
    },
    ruleTypes: { proxy: 0, replace: 0, toc: 0 },
    byKind: {
      rules: group(0, 0, 0, 0),
      tvbox_json: group(0, 0, 0, 0),
      legado_book_source: group(0, 0, 0, 0),
      opml: group(0, 0, 0, 0),
      raw: group(0, 0, 0, 0),
      ai_model: group(0, 0, 0, 0),
    },
    byRuleType: {
      proxy: group(0, 0, 0, 0),
      replace: group(0, 0, 0, 0),
      toc: group(0, 0, 0, 0),
    },
    aiTypes: {
      chat: 0,
      embedding: 0,
      rerank: 0,
      tts: 0,
      asr: 0,
      image: 0,
      video: 0,
      moderation: 0,
    },
    aiEnabled: { all: 0, on: 0, off: 0 },
    ...partial,
  };
}

function resource(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    slug: `r-${id}`,
    name: `资源${id}`,
    kind: 'rules' as const,
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stats: {},
    ...overrides,
  };
}

function payload(options: {
  items?: unknown[];
  page?: number;
  pageSize?: number;
  total?: number;
  totalPages?: number;
  stats?: Record<string, unknown>;
}) {
  const items = options.items ?? [];
  const pageSize = options.pageSize ?? 50;
  const total = options.total ?? items.length;
  const totalPages = options.totalPages ?? Math.max(1, Math.ceil(total / pageSize));
  const page = options.page ?? 1;
  return {
    data: items,
    pagination: { page, pageSize, total, totalPages, hasMore: page < totalPages },
    meta: { stats: statsOf(options.stats) },
  };
}

function currentSearch(): URLSearchParams {
  const text = screen.getByTestId('location').textContent ?? '';
  const query = text.includes('?') ? text.slice(text.indexOf('?') + 1) : '';
  return new URLSearchParams(query);
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.resources.mockResolvedValue(payload({}));
  apiMocks.settings.mockResolvedValue({ data: { settings: {} } });
  apiMocks.subscriptionChecks.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 1, total: 0, totalPages: 1, hasMore: false },
    meta: {
      engineReady: true,
      summary: { total: 0 },
      lastCheckedAt: '',
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
      auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
      activeRun: null,
      generatedAt: '',
    },
  });
  apiMocks.validateResources.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 5, total: 0, totalPages: 1, hasMore: false },
    meta: { summary: { resources: 0, clean: 0, withIssues: 0, errors: 0, warnings: 0 } },
  });
  apiMocks.mcpServers.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    meta: {
      baseUrl: 'https://deck.example.com',
      urlSource: 'setting',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
      builtin: undefined,
      builtinCount: 0,
      serverCount: 0,
      stats: { total: 0, enabled: 0, builtin: 0, tools: 0 },
    },
  });
});

describe('资源列表服务端分页·第 2 页与翻页', () => {
  it('按 URL page 请求第 2 页并渲染当前页与分页控件，翻页写入 URL', async () => {
    const user = userEvent.setup();
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) => {
      const page = typeof params.page === 'number' ? params.page : 1;
      return Promise.resolve(
        payload({
          items: [resource(page + 100, { name: `第${page}页规则` })],
          page,
          total: 120,
          totalPages: 3,
          stats: { total: 120, enabled: 120, kinds: { rules: 120 } },
        }),
      );
    });
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=2' },
    );
    expect(await screen.findByText('第2页规则')).toBeInTheDocument();
    expect(screen.queryByText('第1页规则')).toBeNull();
    expect(apiMocks.resources).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, pageSize: 50 }),
      expect.anything(),
    );
    expect(screen.getByTestId('resources-result-count').textContent).toBe('共 120 个结果');
    const pagination = screen.getByTestId('list-pagination');
    expect(pagination.textContent).toContain('共 120 个 · 第 2/3 页 · 每页 50 个');
    expect(screen.getByTestId('list-pagination-prev')).toBeEnabled();
    expect(screen.getByTestId('list-pagination-next')).toBeEnabled();

    await user.click(screen.getByTestId('list-pagination-next'));
    expect(await screen.findByText('第3页规则')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/?page=3'));
    expect(apiMocks.resources).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 3, pageSize: 50 }),
      expect.anything(),
    );
    expect(screen.getByTestId('list-pagination-next')).toBeDisabled();
  });
});

describe('资源列表服务端分页·加载态', () => {
  it('翻页加载中显示骨架且不显示旧页卡片', async () => {
    const user = userEvent.setup();
    let resolvePage2: (value: unknown) => void = () => {};
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) => {
      const page = typeof params.page === 'number' ? params.page : 1;
      if (page === 2) {
        return new Promise((resolve) => {
          resolvePage2 = resolve;
        });
      }
      return Promise.resolve(
        payload({
          items: [resource(1, { name: '第1页规则' })],
          page: 1,
          total: 120,
          totalPages: 3,
        }),
      );
    });
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/' },
    );
    expect(await screen.findByText('第1页规则')).toBeInTheDocument();
    await user.click(screen.getByTestId('list-pagination-next'));
    await waitFor(() => expect(screen.getByTestId('state-loading')).toBeInTheDocument());
    expect(screen.queryByText('第1页规则')).toBeNull();
    expect(screen.queryByTestId('list-pagination')).toBeNull();
    expect(screen.getByTestId('resources-result-count').textContent).toBe('加载中…');
    resolvePage2(
      payload({
        items: [resource(2, { name: '第2页规则' })],
        page: 2,
        total: 120,
        totalPages: 3,
      }),
    );
    expect(await screen.findByText('第2页规则')).toBeInTheDocument();
  });
});

describe('资源列表服务端分页·越界恢复与清理', () => {
  it('越界页自动 replace 到末页并重新请求', async () => {
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) => {
      const page = typeof params.page === 'number' ? params.page : 1;
      return Promise.resolve(
        payload({
          items: page > 3 ? [] : [resource(page, { name: `第${page}页规则` })],
          page,
          total: 120,
          totalPages: 3,
        }),
      );
    });
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=5' },
    );
    expect(await screen.findByText('第3页规则')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/?page=3'));
    expect(screen.queryByTestId('state-empty')).toBeNull();
  });

  it('非法 page 参数以 replace 清理回默认，并按第 1 页请求', async () => {
    apiMocks.resources.mockResolvedValue(
      payload({ items: [resource(1, { name: '首项' })], total: 1 }),
    );
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=abc' },
    );
    expect(await screen.findByText('首项')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/'));
    expect(apiMocks.resources).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50 }),
      expect.anything(),
    );
  });
});

describe('资源列表服务端分页·首页与空集合', () => {
  it('从第 2 页返回第 1 页时省略 page 参数', async () => {
    const user = userEvent.setup();
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) => {
      const page = typeof params.page === 'number' ? params.page : 1;
      return Promise.resolve(
        payload({
          items: [resource(page, { name: `第${page}页规则` })],
          page,
          total: 120,
          totalPages: 3,
        }),
      );
    });
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=2' },
    );
    expect(await screen.findByText('第2页规则')).toBeInTheDocument();
    await user.click(screen.getByTestId('list-pagination-prev'));
    expect(await screen.findByText('第1页规则')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/'));
  });

  it('空集合时删除 page 并显示无数据空态', async () => {
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) =>
      Promise.resolve(payload({ page: Number(params.page ?? 1), total: 0 })),
    );
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=5' },
    );
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/');
      expect(screen.getByTestId('state-empty')).toBeInTheDocument();
      expect(screen.getByText('还没有资源。')).toBeInTheDocument();
    });
    expect(apiMocks.resources).toHaveBeenCalledWith(
      expect.objectContaining({ page: 5, pageSize: 50 }),
      expect.anything(),
    );
    expect(apiMocks.resources).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50 }),
      expect.anything(),
    );
  });
});

describe('资源列表服务端筛选映射', () => {
  it('路由筛选映射为 kind/ruleType 查询参数', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['/', { page: 1, pageSize: 50 }],
      ['/rules', { page: 1, pageSize: 50, kind: 'rules' }],
      ['/rules/proxy', { page: 1, pageSize: 50, kind: 'rules', ruleType: 'proxy' }],
      ['/rules/replace', { page: 1, pageSize: 50, kind: 'rules', ruleType: 'replace' }],
      ['/rules/toc', { page: 1, pageSize: 50, kind: 'rules', ruleType: 'toc' }],
      ['/tvbox', { page: 1, pageSize: 50, kind: 'tvbox_json' }],
      ['/booksources', { page: 1, pageSize: 50, kind: 'legado_book_source' }],
      ['/opml', { page: 1, pageSize: 50, kind: 'opml' }],
      ['/generic', { page: 1, pageSize: 50, kind: 'raw' }],
      [
        '/ai-models?model=tts&enabled=off&page=2',
        { page: 2, pageSize: 50, kind: 'ai_model', model: 'tts', enabled: 'off' },
      ],
    ];
    for (const [route, expected] of cases) {
      apiMocks.resources.mockClear();
      const view = renderWithProviders(<ResourcesPage />, { route });
      await waitFor(() =>
        expect(apiMocks.resources, route).toHaveBeenCalledWith(expected, expect.anything()),
      );
      view.unmount();
    }
  });
});

describe('资源列表服务端搜索与 URL 状态', () => {
  it('搜索 q 走服务端并删除 URL page，保留无关参数', async () => {
    const user = userEvent.setup();
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) =>
      Promise.resolve(
        payload({
          items: [resource(1, { name: Number(params.page) > 1 ? '第二页' : '第一页' })],
          page: Number(params.page ?? 1),
          total: 120,
          totalPages: 3,
        }),
      ),
    );
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=2&view=grid' },
    );
    expect(await screen.findByText('第二页')).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: '搜索资源' });
    await user.type(search, 'demo');
    await waitFor(() => {
      const params = currentSearch();
      expect(params.get('q')).toBe('demo');
      expect(params.get('page')).toBeNull();
      expect(params.get('view')).toBe('grid');
    });
    await waitFor(() =>
      expect(apiMocks.resources).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, pageSize: 50, q: 'demo' }),
        expect.anything(),
      ),
    );
  });
});

describe('资源列表 URL 归一化', () => {
  it('切换类型路由清空 page/q 并请求新 kind', async () => {
    const user = userEvent.setup();
    apiMocks.resources.mockResolvedValue(
      payload({ items: [resource(1, { name: '首个资源' })], total: 1 }),
    );
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=2&q=abc' },
    );
    await screen.findByTestId('filter-rules');
    await user.click(screen.getByTestId('filter-rules').closest('button') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/rules'));
    await waitFor(() =>
      expect(apiMocks.resources).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, pageSize: 50, kind: 'rules' }),
        expect.anything(),
      ),
    );
  });

  it('非法枚举参数（model/enabled/view）被清理且不传入查询', async () => {
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/ai-models?model=bad&enabled=weird&view=nope' },
    );
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/ai-models'));
    await waitFor(() =>
      expect(apiMocks.resources).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, pageSize: 50, kind: 'ai_model' }),
        expect.anything(),
      ),
    );
  });
});

describe('资源列表 AI 视图筛选', () => {
  it('AI 视图 model 变化删除 page 并请求 model 筛选', async () => {
    const user = userEvent.setup();
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) =>
      Promise.resolve(
        payload({
          items: [],
          page: Number(params.page ?? 1),
          total: 120,
          totalPages: 3,
          stats: { total: 120, enabled: 120, kinds: { ai_model: 120 } },
        }),
      ),
    );
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/ai-models?page=2' },
    );
    const tts = await screen.findByTestId('filter-ai-type-tts');
    await user.click(tts.closest('button') as HTMLElement);
    await waitFor(() => {
      const params = currentSearch();
      expect(params.get('model')).toBe('tts');
      expect(params.get('page')).toBeNull();
    });
    await waitFor(() =>
      expect(apiMocks.resources).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, pageSize: 50, kind: 'ai_model', model: 'tts' }),
        expect.anything(),
      ),
    );
  });
});

describe('资源列表错误态', () => {
  it('错误态保留筛选与页码并可重试', async () => {
    const user = userEvent.setup();
    apiMocks.resources.mockRejectedValueOnce(new Error('网络错误')).mockResolvedValueOnce(
      payload({
        items: [resource(1, { name: '重试成功规则' })],
        page: 2,
        total: 120,
        totalPages: 3,
      }),
    );
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?page=2&q=demo' },
    );
    const errorState = await screen.findByTestId('state-error');
    expect(errorState.textContent).toContain('资源加载失败');
    expect(screen.getByTestId('location').textContent).toBe('/?page=2&q=demo');
    expect(screen.getByRole('searchbox', { name: '搜索资源' })).toHaveValue('demo');
    expect(screen.queryByTestId('list-pagination')).toBeNull();
    expect(screen.getByTestId('resources-result-count').textContent).toBe('—');
    expect(apiMocks.resources).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, pageSize: 50, q: 'demo' }),
      expect.anything(),
    );

    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('重试成功规则')).toBeInTheDocument();
    expect(apiMocks.resources).toHaveBeenCalledTimes(2);
    expect(apiMocks.resources).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, pageSize: 50, q: 'demo' }),
      expect.anything(),
    );
    expect(screen.getByTestId('location').textContent).toBe('/?page=2&q=demo');
  });
});

describe('资源列表空态', () => {
  it('无数据与无匹配空态区分，清除筛选回到 / 并重置 page', async () => {
    const user = userEvent.setup();
    apiMocks.resources.mockImplementation((params: Record<string, unknown> = {}) =>
      Promise.resolve(payload({ page: Number(params.page ?? 1), total: 0 })),
    );
    const empty = renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByText('还没有资源。')).toBeInTheDocument();
    expect(screen.queryByText('清除筛选')).toBeNull();
    empty.unmount();

    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/?q=zzz' },
    );
    expect(await screen.findByText('没有匹配的结果。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清除筛选' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/');
      expect(screen.getByTestId('state-empty')).toBeInTheDocument();
      expect(screen.getByText('还没有资源。')).toBeInTheDocument();
    });
  });
});

describe('资源列表校验横幅', () => {
  it('校验横幅预览最多 5 条并显示问题总数与查看全部入口', async () => {
    apiMocks.resources.mockResolvedValue(
      payload({ items: [resource(1, { name: '规则一' })], total: 1 }),
    );
    apiMocks.validateResources.mockImplementation((params: Record<string, unknown> = {}) => {
      if (params.pageSize === 5) {
        return Promise.resolve({
          data: Array.from({ length: 5 }, (_, index) => ({
            id: index + 1,
            name: `问题${index + 1}`,
            slug: `p-${index + 1}`,
            kind: 'rules',
            errors: 1,
            warnings: 0,
            issues: [{ level: 'error', message: `错误${index + 1}` }],
          })),
          pagination: { page: 1, pageSize: 5, total: 8, totalPages: 2, hasMore: true },
          meta: { summary: { resources: 20, clean: 12, withIssues: 8, errors: 8, warnings: 0 } },
        });
      }
      return Promise.resolve({
        data: [],
        pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
        meta: { summary: { resources: 0, clean: 0, withIssues: 0, errors: 0, warnings: 0 } },
      });
    });
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('validation-banner')).toBeInTheDocument();
    expect(await screen.findByText('查看问题资源（前 5 条，共 8 条）')).toBeInTheDocument();
    expect(screen.getByTestId('action-view-all-validation')).toBeInTheDocument();
  });
});
