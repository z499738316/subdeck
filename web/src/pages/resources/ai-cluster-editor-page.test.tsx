import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  useNavigationType,
  type InitialEntry,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiEndpoint } from '@/lib/ai-endpoints';
import type { AiPricing } from '@/lib/ai-models';
import type { ResourceView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import type { ResourceEditorPageProps } from './types';

const apiMocks = vi.hoisted(() => ({
  resourceUpstreamKeys: vi.fn(),
  addResourceUpstreamKey: vi.fn(),
  updateResourceUpstreamKey: vi.fn(),
  deleteResourceUpstreamKey: vi.fn(),
  reorderResourceUpstreamKeys: vi.fn(),
  updateResource: vi.fn(),
  testAiResource: vi.fn(),
  fetchAiModels: vi.fn(),
  deleteResource: vi.fn(),
  duplicateResource: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/components/common/code-editor', () => ({
  CodeEditor: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange?: (value: string) => void;
    ariaLabel?: string;
  }) => (
    <textarea
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
    />
  ),
}));

import AiClusterEditorPage from './ai-cluster-editor-page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chatEndpoint: AiEndpoint = {
  name: 'Anthropic',
  type: 'anthropic',
  path: '/v1/messages',
  method: 'POST',
};

const embeddingEndpoint: AiEndpoint = {
  name: 'Embeddings',
  type: 'embeddings',
  path: '/v1/embeddings',
  method: 'POST',
};

type FixtureModel = NonNullable<NonNullable<ResourceView['ai']>['models']>[number];

interface FixtureOptions {
  /** null = 不写 ai.models（旧单模型资源）；缺省 = 两行 chat+embedding。 */
  models?: FixtureModel[] | null;
  model?: string;
  endpoints?: AiEndpoint[];
  name?: string;
  auth?: 'auto' | 'none';
  hasKey?: boolean;
  pricingConfigured?: boolean;
}

function defaultModels(): FixtureModel[] {
  return [
    {
      model: 'gpt-4o',
      mappings: ['gpt-4o', 'alias-gpt'],
      enabled: true,
      type: 'chat',
      endpoints: [chatEndpoint],
    },
    {
      model: 'text-embedding-3-large',
      mappings: ['embed'],
      enabled: true,
      type: 'embedding',
      endpoints: [embeddingEndpoint],
    },
  ];
}

function configuredPricing(input = 1): Partial<AiPricing> {
  return {
    mode: 'usage',
    expression: '',
    input,
    output: 2,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 0,
    configured: true,
  };
}

function fixtureAi(options: FixtureOptions = {}): NonNullable<ResourceView['ai']> {
  const models = options.models === null ? undefined : (options.models ?? defaultModels());
  const ai: NonNullable<ResourceView['ai']> = {
    protocol: 'anthropic',
    endpoints: options.endpoints ?? [chatEndpoint],
    baseUrl: 'https://api.example.com/v1',
    model: options.model ?? 'gpt-4o',
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    limits: {},
    auth: options.auth ?? 'auto',
    thinkingPolicy: 'auto',
    hasKey: options.hasKey ?? true,
    budget: {
      enabled: false,
      dailyTokens: 100,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    },
    pricing: configuredPricing(9),
  };
  if (models) ai.models = models;
  return ai;
}

function fixture(options: FixtureOptions = {}): ResourceView {
  return {
    id: 2,
    slug: 'demo-cluster',
    name: options.name ?? '演示集群',
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '演示',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 0,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: fixtureAi(options),
    tvbox: null,
    enabled: true,
    revision: 4,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    stats: {},
    content: '',
  };
}

function pricingFixture(): ResourceView {
  return fixture({
    models: [
      {
        model: 'gpt-4o',
        mappings: ['gpt-4o', 'alias-gpt'],
        enabled: true,
        type: 'chat',
        endpoints: [chatEndpoint],
        pricing: configuredPricing(1),
      },
      defaultModels()[1],
    ],
  });
}

function legacyFixture(): ResourceView {
  return fixture({
    models: null,
    model: 'legacy-chat',
    endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  });
}

let container: HTMLDivElement;
let root: Root;

function mediaQueryList(query: string, matches: boolean): MediaQueryList {
  return {
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  } as unknown as MediaQueryList;
}

async function flush(delay = 0): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, delay));
  });
}

async function waitFor(check: () => boolean, label: string, timeout = 3000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await flush();
    if (check()) return;
  }
  throw new Error(`等待超时：${label}`);
}

/** 路由探针：记录进入列表时的导航类型（POP = navigate(-1)）。 */
function ListProbe() {
  const navigationType = useNavigationType();
  return (
    <div data-testid="list-destination" data-navigation-type={navigationType}>
      AI 模型
    </div>
  );
}

/** 路由探针：副本编辑器收到的 location.state（应只带列表来路）。 */
function CopyProbe() {
  const location = useLocation();
  return (
    <div data-testid="copy-destination" data-navigation-type={useNavigationType()}>
      {JSON.stringify(location.state ?? null)}
    </div>
  );
}

async function renderPage(
  resource: ResourceView = fixture(),
  initialEntry: InitialEntry | InitialEntry[] = '/',
  initialIndex?: number,
): Promise<ReturnType<typeof createMemoryRouter>> {
  const entries: InitialEntry[] = Array.isArray(initialEntry) ? initialEntry : [initialEntry];
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <AiClusterEditorPage
            {...({ resource, reload: vi.fn(async () => undefined) } as ResourceEditorPageProps)}
          />
        ),
      },
      { path: '/ai-models', element: <ListProbe /> },
      { path: '/r/:id', element: <CopyProbe /> },
    ],
    {
      initialEntries: entries,
      ...(initialIndex === undefined ? {} : { initialIndex }),
    },
  );
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  await waitFor(
    () => Boolean(container.querySelector('[data-testid="page-ai-cluster-editor"]')),
    '编辑器渲染',
  );
  await flush();
  await flush();
  return router;
}

function element<T extends Element = HTMLElement>(testId: string): T {
  const found = container.querySelector<T>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`缺少元素：${testId}`);
  return found;
}

function query<T extends Element = HTMLElement>(testId: string): T | null {
  return container.querySelector<T>(`[data-testid="${testId}"]`);
}

function docEl<T extends Element = HTMLElement>(testId: string): T {
  const found = container.ownerDocument.querySelector<T>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`缺少文档元素：${testId}`);
  return found;
}

function docQuery<T extends Element = HTMLElement>(testId: string): T | null {
  return container.ownerDocument.querySelector<T>(`[data-testid="${testId}"]`);
}

async function clickButtonText(text: string): Promise<void> {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) =>
    item.textContent?.trim().includes(text),
  );
  if (!button) throw new Error(`缺少按钮：${text}`);
  await click(button);
}

function drawer(): HTMLElement | null {
  return container.ownerDocument.querySelector<HTMLElement>('[data-testid="model-drawer"]');
}

async function click(target: Element): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await flush();
}

async function clickTab(testId: string): Promise<void> {
  const target = element(testId);
  await act(async () => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
}

async function openRowDrawer(index = 0): Promise<void> {
  await click(element(`model-edit-${index}`));
  await waitFor(() => Boolean(drawer()), `模型 ${index} 抽屉`);
}

function savedAiPayload(): Record<string, unknown> {
  const [, payload] = apiMocks.updateResource.mock.calls[0] as [number, Record<string, unknown>];
  return payload.ai as Record<string, unknown>;
}

function mockSuccessfulTestResult(): void {
  apiMocks.testAiResource.mockResolvedValue({
    data: {
      result: {
        ok: true,
        model: 'gpt-4o',
        latencyMs: 12,
        status: 200,
        protocol: 'anthropic',
        results: [{ type: 'anthropic', status: 200, latencyMs: 10 }],
      },
      warnings: [],
    },
  });
}

beforeEach(() => {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) =>
    mediaQueryList(query, false),
  );
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
  toastMocks.success.mockReset();
  toastMocks.error.mockReset();
  toastMocks.warn.mockReset();
  apiMocks.resourceUpstreamKeys.mockResolvedValue({
    data: {
      max: 10,
      count: 2,
      enabledCount: 2,
      items: [
        { id: 10, name: '密钥 1', keyPrefix: '****', enabled: true, sort: 0 },
        { id: 11, name: '备用', keyPrefix: '******', enabled: true, sort: 1 },
      ],
    },
  });
  apiMocks.fetchAiModels.mockResolvedValue({
    data: {
      ok: true,
      baseUrl: 'https://api.example.com',
      models: [{ id: 'new-model' }],
      count: 1,
      truncated: false,
      emptyMessage: '',
    },
  });
  apiMocks.addResourceUpstreamKey.mockResolvedValue({ keys: [] });
  apiMocks.updateResourceUpstreamKey.mockResolvedValue({ keys: [] });
  apiMocks.deleteResourceUpstreamKey.mockResolvedValue({ deleted: true });
  apiMocks.reorderResourceUpstreamKeys.mockResolvedValue({ keys: [] });
  apiMocks.updateResource.mockResolvedValue({ data: { resource: fixture(), warnings: [] } });
  apiMocks.deleteResource.mockResolvedValue(undefined);
  apiMocks.duplicateResource.mockResolvedValue({
    data: { resource: { ...fixture(), id: 99 }, warnings: [] },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  container.ownerDocument
    .querySelectorAll(
      '[data-testid="model-drawer"], [data-testid="dialog-new-ai-cluster"], [role="alertdialog"]',
    )
    .forEach((node) => node.parentElement?.remove());
});

describe('统一编辑器壳', () => {
  it('单一页头、三分区导航、默认模型分区', async () => {
    await renderPage();
    expect(container.querySelectorAll('[data-testid="resource-editor-header"]')).toHaveLength(1);
    expect(query('cluster-header')).toBeNull();
    expect(element('cluster-editor-shell')).toBeTruthy();
    const tabs = Array.from(container.querySelectorAll('[data-testid^="tab-"]')).map(
      (node) => node.textContent,
    );
    expect(tabs).toEqual(['基础信息', '模型 2', '模型映射 3']);
    expect(element('tab-models').getAttribute('aria-selected')).toBe('true');
    expect(element('model-card-grid')).toBeTruthy();
    expect(element('cluster-name').textContent).toBe('演示集群');
    expect(element('action-back').getAttribute('aria-label')).toBe('返回 AI 模型');
    expect(element('action-back').getAttribute('href')).toBe('/ai-models');
    expect(element('page-ai-cluster-editor').className).not.toContain(
      'max-w-[var(--layout-editor-max)]',
    );
    expect(element('cluster-save-state').textContent).toBe('已保存');
    expect(element('editor-dirty').textContent).toBe('clean');
    expect(element('cluster-enabled')).toBeTruthy();
    expect(element('resource-editor-header').textContent).toContain('AI 模型');
    expect(element('resource-editor-header').textContent).not.toContain('AI 集群');
    expect(element('resource-editor-header').textContent).toContain('密钥已配置');
  });
});

describe('统一编辑器壳·设置与返回', () => {
  it('标题铅笔打开集群设置 Dialog', async () => {
    await renderPage();
    await click(element('action-cluster-edit-name'));
    await waitFor(
      () =>
        Boolean(container.ownerDocument.querySelector('[data-testid="cluster-settings-dialog"]')),
      '集群设置 Dialog',
    );
    expect(
      container.ownerDocument.querySelector('[data-testid="cluster-settings-dialog"]'),
    ).toBeTruthy();
  });

  it('有来路时返回 POP 回 AI 模型列表', async () => {
    const router = await renderPage(
      fixture(),
      ['/ai-models', { pathname: '/', state: { from: { pathname: '/ai-models', search: '' } } }],
      1,
    );
    await click(element('action-back'));
    await waitFor(
      () => Boolean(container.ownerDocument.querySelector('[data-testid="list-destination"]')),
      '返回 AI 模型列表',
    );
    expect(router.state.location.pathname).toBe('/ai-models');
    const list = container.ownerDocument.querySelector<HTMLElement>(
      '[data-testid="list-destination"]',
    );
    expect(list?.getAttribute('data-navigation-type')).toBe('POP');
  });
});

describe('集群删除/副本导航不被残留守卫拦截（R2）', () => {
  it('脏表单删除后落 /ai-models，不出现未保存守卫', async () => {
    const user = userEvent.setup();
    const router = await renderPage();
    // 切换启用开关让 RHF 变为 dirty。
    await click(element('cluster-enabled'));
    expect(element('editor-dirty').textContent).toBe('dirty');

    await user.click(element('action-cluster-more'));
    await user.click(await screen.findByRole('menuitem', { name: '删除模型' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: '删除 AI 模型' }));
    await waitFor(() => Boolean(query('list-destination')), '删除后回 AI 模型列表');
    expect(apiMocks.deleteResource).toHaveBeenCalledWith(2, 4);
    expect(router.state.location.pathname).toBe('/ai-models');
    expect(query('list-destination')?.getAttribute('data-navigation-type')).toBe('REPLACE');
    expect(container.ownerDocument.body.textContent).not.toContain('有未保存的修改');
  });

  it('脏表单创建副本后打开副本编辑器，带回原来路且不出现守卫', async () => {
    const user = userEvent.setup();
    const router = await renderPage(
      fixture(),
      [
        '/ai-models?q=demo',
        { pathname: '/', state: { from: { pathname: '/ai-models', search: '?q=demo' } } },
      ],
      1,
    );
    await click(element('cluster-enabled'));
    expect(element('editor-dirty').textContent).toBe('dirty');

    await user.click(element('action-cluster-more'));
    await user.click(await screen.findByRole('menuitem', { name: '创建模型副本' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('创建后将打开副本编辑器');
    await user.click(within(dialog).getByRole('button', { name: '创建副本' }));

    await waitFor(() => Boolean(query('copy-destination')), '打开副本编辑器');
    expect(apiMocks.duplicateResource).toHaveBeenCalledWith(2);
    expect(router.state.location.pathname).toBe('/r/99');
    expect(JSON.parse(query('copy-destination')?.textContent ?? 'null')).toEqual({
      from: { pathname: '/ai-models', search: '?q=demo' },
    });
    expect(container.ownerDocument.body.textContent).not.toContain('有未保存的修改');
  });
});

describe('统一编辑器壳·分区挂载', () => {
  it('分区首次访问才挂载，切走隐藏不卸载', async () => {
    await renderPage();
    expect(query('basic-tab')).toBeNull();
    await clickTab('tab-basic');
    expect(element('basic-tab')).toBeTruthy();
    await clickTab('tab-models');
    const basicPanel = element('basic-tab').closest('[role="tabpanel"]');
    expect(basicPanel?.hasAttribute('hidden')).toBe(true);
    expect(element('model-card-grid').closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(
      false,
    );
  });
});

describe('三分区与旧深链', () => {
  it('恰好三 Tab、默认模型、基础信息无预算面板', async () => {
    await renderPage();
    expect(element('model-card-grid')).toBeTruthy();
    expect(query('tab-connection')).toBeNull();
    expect(query('tab-billing')).toBeNull();
    expect(query('tab-test')).toBeNull();
    expect(element('tab-basic').textContent).toContain('基础信息');
    expect(element('tab-models').textContent).toContain('模型 2');
    expect(element('tab-mappings').textContent).toContain('模型映射 3');
    await clickTab('tab-basic');
    expect(element('connection-panel')).toBeTruthy();
    expect(element('key-panel')).toBeTruthy();
    expect(query('budget-panel')).toBeNull();
    for (const legacy of [
      '计费与预算',
      '集群默认计费',
      '协议（只读）',
      '允许访问本机与局域网',
      '类型配置',
      '高级（旧数据兼容）',
      '上游映射',
    ]) {
      expect(container.textContent).not.toContain(legacy);
    }
    await clickTab('tab-mappings');
    expect(element('mapping-tab')).toBeTruthy();
    expect(query('mapping-row-0')).toBeTruthy();
  });

  it('旧 ?tab=connection / ?tab=billing / 未知值回退模型 Tab', async () => {
    for (const tab of ['connection', 'billing', 'unknown']) {
      const router = await renderPage(fixture(), `/?tab=${tab}`);
      expect(element('model-card-grid'), tab).toBeTruthy();
      expect(router.state.location.search, tab).toBe('');
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  });

  it('?tab=mappings 直接打开映射 Tab', async () => {
    await renderPage(fixture(), '/?tab=mappings');
    expect(element('mapping-tab')).toBeTruthy();
  });
});

describe('模型卡片与抽屉', () => {
  it('卡片显示上游名/对外名/端点/未计费，搜索覆盖上游名与对外名', async () => {
    await renderPage();
    expect(element('model-upstream-0').textContent).toBe('gpt-4o');
    expect(element('model-mapping-count-0').textContent).toContain('2 个对外名');
    expect(element('model-mappings-0').textContent).toBe('gpt-4o、alias-gpt');
    expect(element('model-endpoints-0').textContent).toContain('Anthropic · /v1/messages');
    expect(element('model-price-source-0').textContent).toBe('价格 未计费');
    const search = element<HTMLInputElement>('model-search');
    await setInput(search, 'alias-gpt');
    expect(element('model-count').textContent).toContain('显示 1 / 2 个模型');
    expect(query('model-card-0')).toBeTruthy();
    expect(query('model-card-1')).toBeNull();
    await setInput(search, 'text-embedding');
    expect(query('model-card-0')).toBeNull();
    expect(query('model-card-1')).toBeTruthy();
  });

  it('整卡点击开抽屉；Switch 与「N 个对外名」不误触', async () => {
    await renderPage();
    await click(docEl('model-enabled-0'));
    expect(drawer()).toBeNull();
    await click(element('model-card-0'));
    await waitFor(() => Boolean(drawer()), '整卡打开抽屉');
    await click(docEl('model-drawer-cancel'));
    await waitFor(() => !drawer(), '抽屉关闭');
    await click(element('model-mapping-count-0'));
    expect(element('mapping-tab')).toBeTruthy();
    expect(drawer()).toBeNull();
  });
});

describe('模型抽屉', () => {
  it('抽屉无对外名/映射输入/能力/typeConfig；端点两列与价格/预算可见', async () => {
    await renderPage();
    await openRowDrawer();
    const name = docEl<HTMLInputElement>('model-drawer-name');
    expect(name.value).toBe('gpt-4o');
    expect(docEl('drawer-endpoint-list')).toBeTruthy();
    expect(docEl('drawer-endpoint-name-0')).toBeTruthy();
    expect(docEl('drawer-endpoint-json-0')).toBeTruthy();
    expect(docEl('drawer-pricing')).toBeTruthy();
    expect(docEl('drawer-budget')).toBeTruthy();
    expect(query('drawer-mappings')).toBeNull();
    expect(container.ownerDocument.body.textContent).not.toContain('管理映射');
    expect(container.ownerDocument.querySelector('[data-testid="drawer-capabilities"]')).toBeNull();
    expect(container.ownerDocument.body.textContent).not.toContain('类型配置');
  });

  it('端点 JSON：无效行内报错，修正后可加预设并保存回卡片', async () => {
    await renderPage();
    await openRowDrawer();
    await setInput(docEl<HTMLInputElement>('drawer-endpoint-json-0'), '[{');
    expect(container.ownerDocument.body.textContent).toContain('JSON 格式错误');
    await setInput(
      docEl<HTMLInputElement>('drawer-endpoint-json-0'),
      '{"path":"/v1/chat/completions","method":"POST"}',
    );
    expect(query('drawer-endpoint-error-0')).toBeNull();
    await click(docEl('drawer-endpoint-add'));
    expect((docEl<HTMLInputElement>('drawer-endpoint-name-1').value || '').length).toBeGreaterThan(
      0,
    );
    await click(docEl('model-drawer-done'));
    await waitFor(() => !drawer(), '端点保存后关闭');
    expect(element('model-endpoints-0').textContent).toContain('2 条端点');
  });

  it('价格：启用计费、chat 禁 per_unit、全 0 提示', async () => {
    await renderPage(pricingFixture());
    await openRowDrawer();
    const toggle = docEl('drawer-pricing-enabled');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(docEl('drawer-pricing-field-input')).toHaveProperty('value', '1');
    await setInput(docEl<HTMLInputElement>('drawer-pricing-field-input'), '0');
    await setInput(docEl<HTMLInputElement>('drawer-pricing-field-output'), '0');
    expect(container.ownerDocument.body.textContent).toContain('所有价格为 0，费用将计为 0。');
    expect(
      docEl('drawer-pricing-mode-per_unit').hasAttribute('disabled') ||
        docEl('drawer-pricing-mode-per_unit').getAttribute('data-disabled') !== null,
    ).toBe(true);
    expect(container.ownerDocument.body.textContent).toContain('对话模型不支持按单位计费');
  });
});

describe('AC7-2 模型抽屉价格说明', () => {
  it('价格区说明：启用计费时出现，关闭时消失（编辑与新建）', async () => {
    await renderPage(pricingFixture());
    await openRowDrawer();
    expect(docQuery('drawer-pricing-note')?.textContent).toContain(
      '修改价格只影响之后的请求，历史费用不变',
    );
    await click(docEl('drawer-pricing-enabled'));
    expect(docQuery('drawer-pricing-note')).toBeNull();
    await click(docEl('drawer-pricing-enabled'));
    expect(docQuery('drawer-pricing-note')).not.toBeNull();

    await click(docEl('model-drawer-cancel'));
    await waitFor(() => !drawer(), '关闭模型抽屉');
    await click(docEl('model-add'));
    await waitFor(() => Boolean(drawer()), '新建模型抽屉');
    expect(docQuery('drawer-pricing-note')).toBeNull();
    await click(docEl('drawer-pricing-enabled'));
    expect(docQuery('drawer-pricing-note')).not.toBeNull();
  });
});

describe('模型映射 Tab', () => {
  it('扁平两列、默认原始名、去重提示与最后一个不可删、搜索', async () => {
    await renderPage();
    await clickTab('tab-mappings');
    expect(element('mapping-original-0')).toHaveProperty('value', 'gpt-4o');
    expect(element('mapping-original-1')).toHaveProperty('value', 'alias-gpt');
    expect(element('mapping-original-2')).toHaveProperty('value', 'embed');
    expect(element<HTMLButtonElement>('mapping-remove-2').disabled).toBe(true);
    await setInput(element<HTMLInputElement>('mapping-original-1'), 'embed2');
    expect(element('tab-mappings').textContent).toContain('模型映射 3');
    await setInput(element<HTMLInputElement>('mapping-search'), 'text-embedding');
    expect(query('mapping-row-2')).toBeTruthy();
    expect(query('mapping-row-0')).toBeNull();
    await clickButtonText('清除搜索');
    expect(query('mapping-row-0')).toBeTruthy();
  });
});

function expectNoLegacyAiKeys(value: Record<string, unknown>, keys: string[]): void {
  for (const key of keys) expect(value).not.toHaveProperty(key);
}

function expectSavedModelPayload(ai: Record<string, unknown>): void {
  const models = ai.models as Record<string, unknown>[];
  expect(models[0]).toMatchObject({
    model: 'gpt-4o',
    mappings: ['gpt-4o', 'alias-new'],
    enabled: true,
    type: 'chat',
  });
  expect(models[0].endpoints).toEqual([
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  expect(ai.model).toBe('gpt-4o');
  expectNoLegacyAiKeys(ai, [
    'capabilities',
    'typeConfig',
    'thinkingPolicy',
    'allowPrivate',
    'pricing',
    'budget',
    'keyStrategy',
    'apiKey',
    'clearKey',
  ]);
}

describe('保存与测试连接', () => {
  it('保存 payload 含模型行与预算，不写资源级预算/key 策略/密钥', async () => {
    await renderPage();
    await clickTab('tab-mappings');
    await setInput(element<HTMLInputElement>('mapping-original-1'), 'alias-new');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '保存请求');
    const [savedId, savedBody, savedRevision] = apiMocks.updateResource.mock.calls[0] as [
      number,
      Record<string, unknown>,
      number,
    ];
    expect(savedId).toBe(2);
    expect(savedBody).not.toHaveProperty('revision');
    expect(savedRevision).toBe(4);
    expectSavedModelPayload(savedAiPayload());
  });

  it('卡片测试连接使用选中行当前草稿，结果在弹窗展示', async () => {
    await renderPage(pricingFixture());
    mockSuccessfulTestResult();
    await click(element('model-test-0'));
    await waitFor(() => apiMocks.testAiResource.mock.calls.length === 1, '测试请求');
    await waitFor(
      () => Boolean(container.ownerDocument.querySelector('[data-testid="model-test-dialog"]')),
      '测试弹窗',
    );
    const payload = apiMocks.testAiResource.mock.calls[0][0] as {
      ai: Record<string, unknown>;
    };
    expect(payload.ai.model).toBe('gpt-4o');
    expect(payload.ai.endpoints).toEqual([
      { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ]);
    for (const key of ['models', 'mappings', 'pricing', 'budget', 'capabilities', 'typeConfig']) {
      expect(payload.ai).not.toHaveProperty(key);
    }
    expect(container.ownerDocument.body.textContent).toContain('连接成功');
  });
});

function emptyEndpointsFixture(): ResourceView {
  return fixture({
    models: [
      {
        model: 'gpt-4o',
        mappings: ['gpt-4o'],
        enabled: true,
        type: 'chat',
        endpoints: [],
      },
      defaultModels()[1],
    ],
  });
}

describe('端点可选', () => {
  it('无端点模型显示自动默认，保存 payload 保留空数组', async () => {
    await renderPage(emptyEndpointsFixture());
    expect(element('model-endpoints-0').textContent).toContain(
      '未配置（自动：Anthropic /v1/messages）',
    );
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '保存请求');
    const models = savedAiPayload().models as Record<string, unknown>[];
    expect(models[0].endpoints).toEqual([]);
  });

  it('端点抽屉预设展示 11 种内置类型，不兼容项禁用', async () => {
    await renderPage();
    await openRowDrawer();
    const select = docEl<HTMLSelectElement>('drawer-endpoint-add-type');
    expect(select.options).toHaveLength(11);
    expect(Array.from(select.options).filter((option) => option.disabled)).not.toHaveLength(0);
    expect(docEl('drawer-endpoint-list').textContent).not.toContain('每个模型至少需要 1 条端点');
  });
});

describe('顶部保存与错误', () => {
  it('保存只在页头：底部无保存条/重复保存按钮', async () => {
    await renderPage();
    expect(query('resource-save-bar')).toBeNull();
    expect(query('editor-save')).toBeNull();
    expect(container.querySelectorAll('[data-testid="action-save-cluster"]')).toHaveLength(1);
    const saveButtons = [...container.querySelectorAll('button')].filter(
      (button) => button.textContent?.trim() === '保存',
    );
    expect(saveButtons).toHaveLength(1);
  });

  it('保存失败横幅固定在页头下，错误可见', async () => {
    apiMocks.updateResource.mockRejectedValue(new Error('网络错误'));
    await renderPage();
    await clickTab('tab-mappings');
    await setInput(element<HTMLInputElement>('mapping-original-0'), 'gpt-4o-new');
    await click(element('action-save-cluster'));
    await waitFor(() => Boolean(query('cluster-save-error')), '保存错误横幅');
    const header = element('resource-editor-header');
    const banner = element('cluster-save-error');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain('保存失败');
    expect(header.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(element('resource-editor-messages').contains(banner)).toBe(true);
  });

  it('409 冲突横幅提供重新加载入口', async () => {
    apiMocks.updateResource.mockRejectedValue(new ApiError({ message: 'conflict', status: 409 }));
    await renderPage();
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await waitFor(() => Boolean(query('cluster-save-reload')), '冲突横幅');
    expect(element('cluster-save-error').textContent).toContain('配置已在其他页面更新');
    expect(query('cluster-save-reload')).toBeTruthy();
  });
});

describe('旧单模型资源', () => {
  it('1 张卡、1 个原始名、打开不 dirty', async () => {
    await renderPage(legacyFixture());
    expect(container.querySelectorAll('li[data-testid^="model-card-"]')).toHaveLength(1);
    expect(element('model-upstream-0').textContent).toBe('legacy-chat');
    expect(element('model-mapping-count-0').textContent).toContain('1 个对外名');
    expect(element('model-mappings-0').textContent).toBe('legacy-chat');
    expect(element('editor-dirty').textContent).toBe('clean');
    await clickTab('tab-mappings');
    expect(element('mapping-original-0')).toHaveProperty('value', 'legacy-chat');
  });
});
