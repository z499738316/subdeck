import { act, useState } from 'react';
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
  resource: vi.fn(),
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
  modelType?: string;
  baseUrl?: string;
  typeConfig?: unknown;
  auth?: 'auto' | 'none';
  hasKey?: boolean;
  thinkingPolicy?: NonNullable<ResourceView['ai']>['thinkingPolicy'];
  pricingConfigured?: boolean;
  enabled?: boolean;
  revision?: number;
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
    baseUrl: options.baseUrl ?? 'https://api.example.com/v1',
    model: options.model ?? 'gpt-4o',
    modelType: options.modelType ?? 'chat',
    typeConfig: options.typeConfig ?? {},
    limits: {},
    auth: options.auth ?? 'auto',
    thinkingPolicy: options.thinkingPolicy ?? 'auto',
    hasKey: options.hasKey ?? true,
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
    enabled: options.enabled ?? true,
    revision: options.revision ?? 4,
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

const ttsEndpoint: AiEndpoint = {
  name: 'Speech',
  type: 'audio-speech',
  path: '/v1/audio/speech',
  method: 'POST',
};

function ttsModel(overrides: Partial<FixtureModel> = {}): FixtureModel {
  return {
    model: 'tts-1',
    mappings: ['tts-1'],
    enabled: true,
    type: 'tts',
    endpoints: [ttsEndpoint],
    ...overrides,
  };
}

function ttsFixture(options: FixtureOptions = {}): ResourceView {
  return fixture({
    models: [ttsModel()],
    model: 'tts-1',
    modelType: 'tts',
    baseUrl: 'https://api.openai.com',
    typeConfig: { provider: 'openai' },
    ...options,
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

async function rerenderPage(resource: ResourceView): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  root = createRoot(container);
  await renderPage(resource);
}

async function renderRefreshablePage(
  initial: ResourceView,
): Promise<(next: ResourceView) => Promise<void>> {
  let setResource: ((resource: ResourceView) => void) | null = null;
  function LiveResourcePage() {
    const [resource, update] = useState(initial);
    setResource = update;
    return (
      <AiClusterEditorPage
        {...({ resource, reload: vi.fn(async () => undefined) } as ResourceEditorPageProps)}
      />
    );
  }
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  const router = createMemoryRouter(
    [
      { path: '/', element: <LiveResourcePage /> },
      { path: '/ai-models', element: <ListProbe /> },
    ],
    { initialEntries: ['/'] },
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
  return async (next: ResourceView) => {
    await act(async () => {
      setResource?.(next);
    });
    await flush();
  };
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

async function setSelect(select: HTMLSelectElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
}

function ttsField<T extends HTMLElement = HTMLInputElement>(name: string): T {
  const found = container.querySelector<T>(`#tts-field-${name}`);
  if (!found) throw new Error(`缺少 TTS 字段：${name}`);
  return found;
}

function thinkingPolicySelect(): HTMLSelectElement {
  const found = container.querySelector<HTMLSelectElement>('#connection-thinking-policy');
  if (!found) throw new Error('缺少 Thinking 策略字段');
  return found;
}

function queryTtsField(name: string): HTMLElement | null {
  return container.querySelector(`#tts-field-${name}`);
}

const TTS_PROVIDER_CASES = [
  {
    provider: 'openai',
    fields: ['provider', 'defaultVoice', 'format'],
    formats: ['', 'mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  },
  {
    provider: 'azure',
    fields: ['provider', 'defaultVoice', 'format', 'apiVersion'],
    formats: ['', 'mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  },
  {
    provider: 'volcengine-v1',
    fields: ['provider', 'defaultVoice', 'format', 'sampleRate', 'cluster'],
    formats: ['', 'mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  },
  {
    provider: 'volcengine-v3',
    fields: [
      'provider',
      'defaultVoice',
      'format',
      'sampleRate',
      'authMode',
      'resourceId',
      'protocol',
    ],
    formats: ['', 'mp3', 'pcm', 'opus', 'ogg_opus'],
  },
  {
    provider: 'minimax',
    fields: ['provider', 'defaultVoice', 'format', 'sampleRate'],
    formats: ['', 'mp3', 'pcm', 'flac', 'wav'],
  },
];

const TTS_OPTIONAL_FIELDS = [
  'defaultVoice',
  'format',
  'sampleRate',
  'authMode',
  'resourceId',
  'protocol',
  'cluster',
  'apiVersion',
];

async function expectTtsProviderCase(
  item: (typeof TTS_PROVIDER_CASES)[number],
  first: boolean,
): Promise<void> {
  const resource = ttsFixture({ typeConfig: { provider: item.provider } });
  if (first) await renderPage(resource);
  else await rerenderPage(resource);
  await clickTab('tab-basic');
  expect(ttsField<HTMLSelectElement>('provider').value).toBe(item.provider);
  if (item.provider === 'openai') {
    const labels = Array.from(ttsField<HTMLSelectElement>('provider').options).map(
      (option) => option.textContent,
    );
    expect(labels).toEqual([
      '请选择供应商',
      'OpenAI',
      'Azure',
      '火山引擎 v1',
      '火山引擎 v3',
      'MiniMax',
    ]);
  }
  for (const name of TTS_OPTIONAL_FIELDS) {
    expect(Boolean(queryTtsField(name)), `${item.provider} ${name}`).toBe(
      item.fields.includes(name),
    );
  }
  const formatSelect = ttsField<HTMLSelectElement>('format');
  expect(Array.from(formatSelect.options).map((option) => option.value)).toEqual(item.formats);
  if (item.provider === 'volcengine-v3') {
    const protocol = ttsField<HTMLSelectElement>('protocol');
    expect(Array.from(protocol.options).map((option) => option.value)).toEqual([
      '',
      'http-chunked',
    ]);
    expect(ttsField('defaultVoice').placeholder).toBe('默认 zh_female_xiaohe_uranus_bigtts');
  } else {
    expect(ttsField('defaultVoice').placeholder).toBe('留空时需请求带 voice');
  }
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
  apiMocks.resource.mockResolvedValue({ data: fixture() });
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
  it('恰好三 Tab、默认模型、非 TTS 基础信息无预算与 TTS 面板', async () => {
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
    expect(query('tts-config-panel')).toBeNull();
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
  it('非 TTS 抽屉无对外名/映射输入/能力/typeConfig；端点两列与价格/预算可见', async () => {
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
  expect(ai.thinkingPolicy).toBe('auto');
  const legacyKeys = ['capabilities', 'allowPrivate', 'pricing', 'budget', 'apiKey', 'clearKey'];
  expectNoLegacyAiKeys(ai, legacyKeys);
  // 非 TTS 资源不写 typeConfig（TTS 资源见下方 TTS 用例）。
  expectNoLegacyAiKeys(ai, ['typeConfig']);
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
});

async function openConflict(status = 409): Promise<void> {
  apiMocks.updateResource.mockRejectedValue(new ApiError({ message: 'conflict', status }));
  await renderPage(fixture());
  await clickTab('tab-mappings');
  await setInput(element<HTMLInputElement>('mapping-original-0'), 'draft-model');
  await click(element('action-save-cluster'));
  await waitFor(() => Boolean(docQuery('editor-conflict')), '冲突弹窗');
}

function conflictEl(): HTMLElement {
  return docEl('editor-conflict');
}

function conflictField(testId: string): string {
  return conflictEl().querySelector(`[data-testid="${testId}"]`)?.textContent ?? '';
}

describe('保存冲突 · 读取与取消（AC-09）', () => {
  it('409 打开弹窗：读取中禁用覆盖/重载，随后展示服务端摘要，不显示旧横幅', async () => {
    let resolveServer: ((value: { data: ResourceView }) => void) | null = null;
    apiMocks.resource.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveServer = resolve;
        }),
    );
    await openConflict();
    const dialog = conflictEl();
    expect(dialog.textContent).toContain('资源在其他地方被修改');
    expect(dialog.textContent).toContain('正在读取服务端最新状态…');
    expect(conflictField('conflict-local-revision')).toBe('4');
    expect(conflictField('conflict-server-revision')).toBe('—');
    expect(within(dialog).getByRole('button', { name: '覆盖保存' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '重新加载' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeEnabled();
    expect(query('cluster-save-error')).toBeNull();
    expect(query('cluster-save-reload')).toBeNull();
    expect(apiMocks.resource).toHaveBeenCalledWith(2);
    await act(async () => {
      resolveServer?.({ data: fixture({ revision: 5, name: '服务端 v5' }) });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => conflictField('conflict-server-revision') === '5', '摘要加载');
    expect(conflictField('conflict-server-name')).toBe('服务端 v5');
    expect(conflictField('conflict-server-enabled')).toBe('启用');
    expect(within(conflictEl()).getByRole('button', { name: '覆盖保存' })).toBeEnabled();
    expect(within(conflictEl()).getByRole('button', { name: '重新加载' })).toBeEnabled();
  });

  it('取消关闭弹窗并保留本地草稿，不重复请求', async () => {
    apiMocks.resource.mockResolvedValue({ data: fixture({ revision: 5 }) });
    await openConflict();
    await waitFor(() => conflictField('conflict-server-revision') === '5', '摘要加载');
    await click(within(conflictEl()).getByRole('button', { name: '取消' }));
    await waitFor(() => !docQuery('editor-conflict'), '关闭弹窗');
    expect(element<HTMLInputElement>('mapping-original-0').value).toBe('draft-model');
    expect(element('editor-dirty').textContent).toBe('dirty');
    expect(apiMocks.updateResource).toHaveBeenCalledTimes(1);
    expect(apiMocks.resource).toHaveBeenCalledTimes(1);
    expect(toastMocks.error).not.toHaveBeenCalled();
  });
});

describe('保存冲突 · 重载与覆盖（AC-09）', () => {
  it('重新加载丢弃本地草稿并重置为服务端最新表单', async () => {
    const server = fixture({
      revision: 7,
      models: [
        { ...defaultModels()[0], model: 'server-model', mappings: ['server-model'] },
        defaultModels()[1],
      ],
    });
    apiMocks.resource.mockResolvedValue({ data: server });
    await openConflict();
    await waitFor(() => conflictField('conflict-server-revision') === '7', '摘要加载');
    await click(within(conflictEl()).getByRole('button', { name: '重新加载' }));
    await waitFor(() => !docQuery('editor-conflict'), '关闭弹窗');
    await waitFor(
      () => element<HTMLInputElement>('mapping-original-0').value === 'server-model',
      '表单重置',
    );
    expect(element('editor-dirty').textContent).toBe('clean');
    expect(apiMocks.updateResource).toHaveBeenCalledTimes(1);
  });

  it('覆盖保存使用最新服务端 revision 作 If-Match，请求体不含 revision/force', async () => {
    apiMocks.resource.mockResolvedValue({ data: fixture({ revision: 5 }) });
    apiMocks.updateResource
      .mockRejectedValueOnce(new ApiError({ message: 'conflict', status: 409 }))
      .mockResolvedValueOnce({ data: { resource: fixture({ revision: 8 }), warnings: [] } });
    await renderPage(fixture());
    await clickTab('tab-mappings');
    await setInput(element<HTMLInputElement>('mapping-original-0'), 'draft-model');
    await click(element('action-save-cluster'));
    await waitFor(() => Boolean(docQuery('editor-conflict')), '冲突弹窗');
    await waitFor(() => conflictField('conflict-server-revision') === '5', '摘要加载');
    await click(within(conflictEl()).getByRole('button', { name: '覆盖保存' }));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 2, '覆盖请求');
    const [id, body, revision] = apiMocks.updateResource.mock.calls[1] as [
      number,
      Record<string, unknown>,
      number,
    ];
    expect(id).toBe(2);
    expect(revision).toBe(5);
    expect(body).not.toHaveProperty('revision');
    expect(body).not.toHaveProperty('force');
    expect(JSON.stringify(body)).not.toContain('"force"');
    await waitFor(() => !docQuery('editor-conflict'), '关闭弹窗');
    await waitFor(() => element('editor-dirty').textContent === 'clean', '表单重置');
    expect(toastMocks.success).toHaveBeenCalledWith('集群保存完成');
  });
});

describe('保存冲突 · 再次冲突与读取失败（AC-09）', () => {
  it('覆盖再次 409/412 不自动重试：刷新摘要并聚焦提示，再次确认后才覆盖最新 revision', async () => {
    apiMocks.resource
      .mockResolvedValueOnce({ data: fixture({ revision: 5 }) })
      .mockResolvedValueOnce({ data: fixture({ revision: 6, name: '服务端 v6' }) });
    apiMocks.updateResource
      .mockRejectedValueOnce(new ApiError({ message: 'conflict', status: 409 }))
      .mockRejectedValueOnce(new ApiError({ message: 'conflict', status: 412 }))
      .mockResolvedValueOnce({ data: { resource: fixture({ revision: 9 }), warnings: [] } });
    await renderPage(fixture());
    await clickTab('tab-mappings');
    await setInput(element<HTMLInputElement>('mapping-original-0'), 'draft-model');
    await click(element('action-save-cluster'));
    await waitFor(() => Boolean(docQuery('editor-conflict')), '冲突弹窗');
    await waitFor(() => conflictField('conflict-server-revision') === '5', '首次摘要');
    await click(within(conflictEl()).getByRole('button', { name: '覆盖保存' }));
    await waitFor(
      () => (docQuery('editor-conflict')?.textContent ?? '').includes('修订号 5 → 6'),
      '再次冲突提示',
    );
    expect(apiMocks.updateResource).toHaveBeenCalledTimes(2);
    expect(conflictField('conflict-server-revision')).toBe('6');
    expect(conflictField('conflict-server-name')).toBe('服务端 v6');
    const alert = within(conflictEl()).getByRole('alert');
    expect(alert.textContent).toContain(
      '服务端在你确认期间再次更新（修订号 5 → 6），尚未覆盖。请确认最新版本后重试。',
    );
    await waitFor(() => alert.ownerDocument.activeElement === alert, '聚焦再次冲突提示');
    await click(within(conflictEl()).getByRole('button', { name: '覆盖保存' }));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 3, '再次覆盖请求');
    expect(apiMocks.updateResource.mock.calls[2][2]).toBe(6);
    await waitFor(() => !docQuery('editor-conflict'), '关闭弹窗');
  });

  it('读取失败显示错误与重试，重试成功后恢复摘要', async () => {
    apiMocks.resource
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce({ data: fixture({ revision: 5 }) });
    await openConflict();
    await waitFor(
      () => conflictEl().textContent?.includes('读取服务端最新状态失败：网络错误') ?? false,
      '读取失败提示',
    );
    expect(within(conflictEl()).getByRole('button', { name: '覆盖保存' })).toBeDisabled();
    expect(within(conflictEl()).getByRole('button', { name: '重新加载' })).toBeDisabled();
    await click(within(conflictEl()).getByRole('button', { name: '重试' }));
    await waitFor(() => conflictField('conflict-server-revision') === '5', '重试后摘要');
    expect(within(conflictEl()).getByRole('button', { name: '覆盖保存' })).toBeEnabled();
  });
});

describe('保存冲突 · 背景刷新不推进 baseRevision（AC-09）', () => {
  it('本地草稿保存仍冲突并展示最新服务端版本，不静默成功', async () => {
    apiMocks.resource.mockResolvedValue({
      data: fixture({ revision: 5, name: '服务端 v5' }),
    });
    apiMocks.updateResource.mockImplementation(
      async (_id: number, _body: unknown, revision: number) => {
        if (revision === 4) throw new ApiError({ message: 'conflict', status: 409 });
        return { data: { resource: fixture({ revision: 6 }), warnings: [] } };
      },
    );
    const refreshResource = await renderRefreshablePage(fixture({ revision: 4 }));
    await clickTab('tab-mappings');
    await setInput(element<HTMLInputElement>('mapping-original-0'), 'draft-model');
    await refreshResource(fixture({ revision: 5, name: '服务端 v5' }));
    expect(element<HTMLInputElement>('mapping-original-0').value).toBe('draft-model');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '保存请求');
    const call = apiMocks.updateResource.mock.calls[0] as [number, Record<string, unknown>, number];
    expect(call[2]).toBe(4);
    await waitFor(() => Boolean(docQuery('editor-conflict')), '冲突弹窗');
    await waitFor(() => conflictField('conflict-server-revision') === '5', '最新摘要');
    expect(conflictField('conflict-server-name')).toBe('服务端 v5');
    expect(conflictField('conflict-local-revision')).toBe('4');
    expect(toastMocks.success).not.toHaveBeenCalled();
  });
});

describe('保存冲突 · 重载失败后重试（AC-09）', () => {
  it('重试可重新拉取、恢复并关闭弹窗，后续保存使用新基础 revision', async () => {
    const server = fixture({
      revision: 7,
      models: [
        { ...defaultModels()[0], model: 'server-model', mappings: ['server-model'] },
        defaultModels()[1],
      ],
    });
    apiMocks.resource
      .mockResolvedValueOnce({ data: fixture({ revision: 5 }) })
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce({ data: server });
    await openConflict();
    await waitFor(() => conflictField('conflict-server-revision') === '5', '摘要加载');
    await click(within(conflictEl()).getByRole('button', { name: '重新加载' }));
    await waitFor(
      () => conflictEl().textContent?.includes('读取服务端最新状态失败：网络错误') ?? false,
      '重载失败提示',
    );
    expect(within(conflictEl()).getByRole('button', { name: '重新加载' })).toBeDisabled();
    await click(within(conflictEl()).getByRole('button', { name: '重试' }));
    await waitFor(() => !docQuery('editor-conflict'), '关闭弹窗');
    await waitFor(
      () => element<HTMLInputElement>('mapping-original-0').value === 'server-model',
      '表单重置',
    );
    expect(element('editor-dirty').textContent).toBe('clean');
    expect(apiMocks.resource).toHaveBeenCalledTimes(3);
    expect(apiMocks.updateResource).toHaveBeenCalledTimes(1);
    apiMocks.updateResource.mockResolvedValueOnce({
      data: { resource: fixture({ revision: 8 }), warnings: [] },
    });
    await setInput(element<HTMLInputElement>('mapping-original-0'), 'after-reload');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 2, '重载后保存请求');
    expect(apiMocks.updateResource.mock.calls[1][2]).toBe(7);
  });
});

describe('保存冲突 · 删除与覆盖失败（AC-09）', () => {
  it('GET 404 显示资源被删除，禁用覆盖/重新加载且无重试', async () => {
    apiMocks.resource.mockRejectedValue(new ApiError({ message: 'not found', status: 404 }));
    await openConflict();
    await waitFor(
      () => conflictEl().textContent?.includes('资源被删除，无法覆盖保存，请返回列表。') ?? false,
      '删除提示',
    );
    expect(within(conflictEl()).getByRole('button', { name: '覆盖保存' })).toBeDisabled();
    expect(within(conflictEl()).getByRole('button', { name: '重新加载' })).toBeDisabled();
    expect(within(conflictEl()).queryByRole('button', { name: '重试' })).toBeNull();
    await click(within(conflictEl()).getByRole('button', { name: '取消' }));
    await waitFor(() => !docQuery('editor-conflict'), '关闭弹窗');
  });

  it('覆盖非冲突失败在弹窗内提示并保留摘要与草稿', async () => {
    apiMocks.resource.mockResolvedValue({ data: fixture({ revision: 5 }) });
    apiMocks.updateResource
      .mockRejectedValueOnce(new ApiError({ message: 'conflict', status: 409 }))
      .mockRejectedValueOnce(new ApiError({ message: '字段校验失败', status: 422 }));
    await renderPage(fixture());
    await clickTab('tab-mappings');
    await setInput(element<HTMLInputElement>('mapping-original-0'), 'draft-model');
    await click(element('action-save-cluster'));
    await waitFor(() => Boolean(docQuery('editor-conflict')), '冲突弹窗');
    await waitFor(() => conflictField('conflict-server-revision') === '5', '摘要加载');
    await click(within(conflictEl()).getByRole('button', { name: '覆盖保存' }));
    await waitFor(
      () => (docQuery('editor-conflict')?.textContent ?? '').includes('保存失败：字段校验失败'),
      '保存失败提示',
    );
    expect(conflictField('conflict-server-revision')).toBe('5');
    await click(within(conflictEl()).getByRole('button', { name: '取消' }));
    await waitFor(() => !docQuery('editor-conflict'), '关闭弹窗');
    expect(element<HTMLInputElement>('mapping-original-0').value).toBe('draft-model');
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

describe('TTS 上游配置 · 显示条件', () => {
  it('非 TTS 资源不显示面板且保存 payload 不带 typeConfig', async () => {
    await renderPage(fixture({ typeConfig: { provider: 'openai', format: 'mp3' } }));
    await clickTab('tab-basic');
    expect(query('tts-config-panel')).toBeNull();
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '非 TTS 保存');
    expect(savedAiPayload()).not.toHaveProperty('typeConfig');
  });

  it('含 TTS 模型行的混合资源显示面板', async () => {
    await renderPage(
      fixture({
        models: [defaultModels()[0], ttsModel()],
        typeConfig: { provider: 'openai' },
      }),
    );
    await clickTab('tab-basic');
    expect(query('tts-config-panel')).toBeTruthy();
    expect(element('tts-config-panel').textContent).toContain('TTS 上游配置');
    expect(element('tts-config-panel').textContent).toContain('资源级配置');
  });
});

describe('TTS 上游配置 · 旧合法 provider 回读', () => {
  it('旧合法 provider 回读并保存白名单；保存后按响应重置', async () => {
    const typeConfig = {
      provider: 'volcengine-v3',
      defaultVoice: 'voice-x',
      format: 'ogg_opus',
      sampleRate: 24000,
      authMode: 'legacy',
      resourceId: 'seed-tts-2.0',
      protocol: 'http-chunked',
    };
    const saved = ttsFixture({
      baseUrl: 'https://openspeech.bytedance.com',
      typeConfig,
    });
    apiMocks.updateResource.mockResolvedValue({ data: { resource: saved, warnings: [] } });
    await renderPage(ttsFixture({ baseUrl: 'https://openspeech.bytedance.com', typeConfig }));
    await clickTab('tab-basic');
    const panel = element('tts-config-panel');
    expect(panel.textContent).not.toContain('需重新保存');
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('volcengine-v3');
    expect(ttsField('defaultVoice').value).toBe('voice-x');
    expect(ttsField<HTMLSelectElement>('format').value).toBe('ogg_opus');
    expect(ttsField<HTMLSelectElement>('sampleRate').value).toBe('24000');
    expect(ttsField<HTMLSelectElement>('authMode').value).toBe('legacy');
    expect(panel.textContent).toContain('appid|access_token 两段 Key');
    expect(ttsField('resourceId').value).toBe('seed-tts-2.0');
    expect(ttsField<HTMLSelectElement>('protocol').value).toBe('http-chunked');
    expect(queryTtsField('cluster')).toBeNull();
    expect(queryTtsField('apiVersion')).toBeNull();
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, 'TTS 保存');
    const payload = savedAiPayload();
    expect(payload.typeConfig).toEqual(typeConfig);
    await waitFor(() => element('editor-dirty').textContent === 'clean', '保存后重置');
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('volcengine-v3');
    expect(ttsField('defaultVoice').value).toBe('voice-x');
  });
});

describe('TTS 上游配置 · 五 provider 条件字段', () => {
  it('五 provider 按条件显示字段与格式选项', async () => {
    let first = true;
    for (const item of TTS_PROVIDER_CASES) {
      await expectTtsProviderCase(item, first);
      first = false;
    }
  });
});

describe('TTS 上游配置 · 缺 provider 告警', () => {
  it('缺 provider 显示需重新配置告警、徽标与状态并阻止保存', async () => {
    await renderPage(ttsFixture({ typeConfig: {}, enabled: false }));
    expect(element('resource-editor-header').textContent).toContain('需重新配置 provider');
    await clickTab('tab-basic');
    expect(element('tab-basic').textContent).toContain('需重新配置 provider');
    const panel = element('tts-config-panel');
    expect(panel.textContent).toContain('需重新配置 provider');
    expect(panel.textContent).toContain(
      '缺少上游供应商，资源停用；选择供应商并保存后，请手动启用。',
    );
    expect(panel.textContent).not.toContain('502');
    expect(panel.textContent).not.toContain('需重新保存');
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('');
    expect(queryTtsField('format')).toBeNull();
    await setInput(ttsField('defaultVoice'), 'alloy');
    await click(element('action-save-cluster'));
    await flush(20);
    expect(apiMocks.updateResource).not.toHaveBeenCalled();
    expect(container.textContent).toContain('TTS 上游配置 · 上游供应商：请选择上游供应商');
    await waitFor(
      () => ttsField('provider').getAttribute('aria-invalid') === 'true',
      'provider 字段错误态',
    );
    const summaryButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('TTS 上游配置 · 上游供应商'),
    );
    expect(summaryButton).toBeTruthy();
    await click(summaryButton as Element);
    await waitFor(
      () => container.ownerDocument.activeElement === ttsField('provider'),
      '聚焦 TTS provider',
    );
  });

  it('非法 provider 追加截断 32 字符的告警', async () => {
    const longInvalid = 'x'.repeat(40);
    await renderPage(ttsFixture({ typeConfig: { provider: longInvalid } }));
    await clickTab('tab-basic');
    const text = element('tts-config-panel').textContent;
    expect(text).toContain(
      `当前上游供应商「${'x'.repeat(32)}」不受支持，资源停用；重新选择并保存后，请手动启用。`,
    );
    expect(text).not.toContain('x'.repeat(40));
    expect(text).not.toContain('502');
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('');
  });
});

describe('TTS 上游配置 · 停用重配与手动启用（AC-02）', () => {
  it('停用资源缺 provider 禁用页头开关；保存合法 provider 保持停用并提示，再手动启用保存', async () => {
    const saved = ttsFixture({ typeConfig: { provider: 'openai' }, enabled: false });
    apiMocks.updateResource
      .mockResolvedValueOnce({ data: { resource: saved, warnings: [] } })
      .mockResolvedValueOnce({
        data: { resource: { ...saved, enabled: true, revision: 6 }, warnings: [] },
      });
    await renderPage(ttsFixture({ typeConfig: {}, enabled: false }));
    const beforeSave = docEl<HTMLButtonElement>('cluster-enabled');
    expect(beforeSave.disabled).toBe(true);
    expect(beforeSave.getAttribute('aria-label')).toBe('模型启用（需先配置 TTS 上游供应商）');
    expect(beforeSave.getAttribute('title')).toBe('需先配置并保存 TTS 上游供应商，再手动启用');
    await clickTab('tab-basic');
    await setSelect(ttsField<HTMLSelectElement>('provider'), 'openai');
    expect(docEl<HTMLButtonElement>('cluster-enabled').disabled).toBe(true);
    expect(element('tts-config-panel').textContent).toContain(
      '保存提交整份配置；留空即清空回默认。',
    );
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '重配保存');
    await waitFor(
      () =>
        toastMocks.success.mock.calls.some(
          (call) => call[0] === '配置保存完成' && call[1] === '资源保持停用，请在页头启用并保存。',
        ),
      '配置保存完成 Toast',
    );
    expect(element('tts-config-panel').textContent).not.toContain('需重新配置 provider');
    expect(element('tts-config-panel').textContent).toContain(
      '资源停用中；在页头打开启用开关并保存后生效。',
    );
    expect(element('resource-editor-header').textContent).not.toContain('需重新配置 provider');
    const afterSave = docEl<HTMLButtonElement>('cluster-enabled');
    expect(afterSave.disabled).toBe(false);
    expect(afterSave.getAttribute('aria-checked')).toBe('false');
    await click(afterSave);
    expect(afterSave.getAttribute('aria-checked')).toBe('true');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 2, '手动启用保存');
    const body = apiMocks.updateResource.mock.calls[1][1] as { enabled?: boolean };
    expect(body.enabled).toBe(true);
    await waitFor(
      () => toastMocks.success.mock.calls.some((call) => call[0] === '集群保存完成'),
      '普通保存成功 Toast',
    );
  });
});

describe('TTS 上游配置 · 禁用态与整对象保存（AC-02）', () => {
  it('残留启用但 provider 非法时页头开关允许关闭', async () => {
    await renderPage(ttsFixture({ typeConfig: { provider: 'unknown' }, enabled: true }));
    const toggle = docEl<HTMLButtonElement>('cluster-enabled');
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('合法 provider 但停用时显示中性停用说明', async () => {
    await renderPage(ttsFixture({ enabled: false }));
    await clickTab('tab-basic');
    expect(element('tts-config-panel').textContent).toContain(
      '资源停用中；在页头打开启用开关并保存后生效。',
    );
    expect(query('tts-config-panel')?.textContent).not.toContain('需重新配置 provider');
  });

  it('编辑其他字段保留完整 TTS 配置；清空可选字段保存不发送该键', async () => {
    const initial = ttsFixture({
      typeConfig: { provider: 'openai', defaultVoice: 'keep-voice', format: 'mp3' },
    });
    apiMocks.updateResource.mockResolvedValueOnce({
      data: { resource: ttsFixture({ typeConfig: { provider: 'openai' } }), warnings: [] },
    });
    await renderPage(initial);
    await clickTab('tab-basic');
    await setInput(ttsField('defaultVoice'), '');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '清空后保存');
    expect(savedAiPayload().typeConfig).toEqual({ provider: 'openai', format: 'mp3' });

    apiMocks.updateResource.mockClear();
    apiMocks.updateResource.mockResolvedValue({ data: { resource: initial, warnings: [] } });
    await rerenderPage(initial);
    await clickTab('tab-basic');
    await setSelect(thinkingPolicySelect(), 'never');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '编辑其他字段保存');
    expect(savedAiPayload().typeConfig).toEqual({
      provider: 'openai',
      defaultVoice: 'keep-voice',
      format: 'mp3',
    });
  });
});

describe('TTS 上游配置 · 历史 sse 拦截', () => {
  it('历史 sse 协议顶部与字段提示并阻止保存，改选后可保存', async () => {
    const config = { provider: 'volcengine-v3', format: 'mp3', protocol: 'sse' };
    apiMocks.updateResource.mockResolvedValue({
      data: {
        resource: ttsFixture({
          baseUrl: 'https://openspeech.bytedance.com',
          typeConfig: { ...config, protocol: 'http-chunked' },
        }),
        warnings: [],
      },
    });
    await renderPage(
      ttsFixture({ baseUrl: 'https://openspeech.bytedance.com', typeConfig: config }),
    );
    await clickTab('tab-basic');
    const message = '当前协议 sse 本版本不支持，请选择 http-chunked 后保存。';
    expect(element('tts-config-panel').textContent).toContain(message);
    expect(ttsField('protocol').getAttribute('aria-invalid')).toBe('true');
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await flush(20);
    expect(apiMocks.updateResource).not.toHaveBeenCalled();
    expect(container.textContent).toContain(`TTS 上游配置 · 协议：${message}`);
    await setSelect(ttsField<HTMLSelectElement>('protocol'), 'http-chunked');
    expect(element('tts-config-panel').textContent).not.toContain(message);
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '修正 sse 后保存');
    expect(savedAiPayload().typeConfig).toMatchObject({
      provider: 'volcengine-v3',
      format: 'mp3',
      protocol: 'http-chunked',
    });
  });
});

describe('TTS 上游配置 · 服务端错误映射', () => {
  it('服务端 typeConfig 字段错误映射到 tts.* 并保留已填内容', async () => {
    apiMocks.updateResource.mockRejectedValue(
      new ApiError({
        message: '参数错误',
        status: 422,
        fieldErrors: [
          { path: 'ai.typeConfig.provider', message: '供应商不可用' },
          { path: 'typeConfig.format', message: '格式不可用' },
        ],
      }),
    );
    await renderPage(ttsFixture({ typeConfig: { provider: 'openai', format: 'mp3' } }));
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await waitFor(
      () => container.textContent?.includes('TTS 上游配置 · 上游供应商：供应商不可用') || false,
      '服务端字段错误摘要',
    );
    expect(container.textContent).toContain('TTS 上游配置 · 默认格式：格式不可用');
    expect(element('cluster-save-error').textContent).toContain('参数错误');
    await waitFor(() => Boolean(query('tts-config-panel')), '切到基础信息');
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('openai');
    expect(ttsField<HTMLSelectElement>('format').value).toBe('mp3');
    expect(ttsField('provider').getAttribute('aria-invalid')).toBe('true');
    expect(ttsField('format').getAttribute('aria-invalid')).toBe('true');
    const summaryButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('TTS 上游配置 · 上游供应商'),
    );
    expect(summaryButton).toBeTruthy();
    await click(summaryButton as Element);
    await waitFor(
      () => container.ownerDocument.activeElement === queryTtsField('provider'),
      '点击错误条目后聚焦服务端错误字段',
      5000,
    );
  });

  it('未映射的服务端字段错误进入保存错误横幅', async () => {
    apiMocks.updateResource.mockRejectedValue(
      new ApiError({
        message: '参数错误',
        status: 422,
        fieldErrors: [{ path: 'ai.typeConfig.unknownKey', message: '未知配置项' }],
      }),
    );
    await renderPage(ttsFixture());
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await waitFor(() => Boolean(query('cluster-save-error')), '保存错误横幅');
    expect(element('cluster-save-error').textContent).toContain('参数错误：未知配置项');
  });
});

describe('TTS 上游配置 · provider 切换', () => {
  it('切换需确认：取消保留旧值与旧 provider；确认应用并提示、保存不残留旧字段', async () => {
    const baseUrl = 'https://openspeech.bytedance.com';
    apiMocks.updateResource.mockResolvedValue({
      data: {
        resource: ttsFixture({
          baseUrl,
          typeConfig: { provider: 'minimax', format: 'mp3' },
        }),
        warnings: [],
      },
    });
    await renderPage(
      ttsFixture({
        baseUrl,
        typeConfig: { provider: 'volcengine-v1', format: 'aac', cluster: 'legacy-cluster' },
      }),
    );
    await clickTab('tab-basic');
    await setSelect(ttsField<HTMLSelectElement>('provider'), 'minimax');
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('切换 TTS 供应商？');
    expect(dialog.textContent).toContain(
      '切换到 MiniMax 后，默认格式重置为 mp3；清除 Cluster；默认音色与接口地址保留。',
    );
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('volcengine-v1');
    expect(ttsField('cluster').value).toBe('legacy-cluster');
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(
      () => !container.ownerDocument.querySelector('[role="alertdialog"]'),
      '取消关闭确认',
    );
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('volcengine-v1');
    expect(ttsField('cluster').value).toBe('legacy-cluster');
    expect(ttsField<HTMLSelectElement>('format').value).toBe('aac');
    expect(container.textContent).not.toContain('切换为 MiniMax');

    await setSelect(ttsField<HTMLSelectElement>('provider'), 'minimax');
    const confirmDialog = await screen.findByRole('alertdialog');
    await user.click(within(confirmDialog).getByRole('button', { name: '切换供应商' }));
    await waitFor(() => !container.ownerDocument.querySelector('[role="alertdialog"]'), '确认关闭');
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('minimax');
    expect(ttsField<HTMLSelectElement>('format').value).toBe('mp3');
    expect(queryTtsField('cluster')).toBeNull();
    const notice = Array.from(container.querySelectorAll('[role="status"]')).find((node) =>
      node.textContent?.includes('切换为 MiniMax'),
    );
    expect(notice?.textContent).toBe('切换为 MiniMax：默认格式重置为 mp3；清除 Cluster。');
    expect(notice?.getAttribute('aria-live')).toBe('polite');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '切换后保存');
    expect(savedAiPayload().typeConfig).toEqual({ provider: 'minimax', format: 'mp3' });
  });
});

describe('TTS 上游配置 · 切换直接应用', () => {
  it('无需清理时直接应用并提示；纯 TTS 默认地址 host 与 Azure 即时必填', async () => {
    await renderPage(ttsFixture({ baseUrl: '', typeConfig: { provider: 'openai' } }));
    const header = element('resource-editor-header');
    expect(header.textContent).toContain('api.openai.com');
    expect(header.textContent).not.toContain('未填写接口地址');
    expect(header.textContent).toContain('配置完整');
    await clickTab('tab-basic');
    const baseInput = container.querySelector(
      '[data-connection-field="baseUrl"]',
    ) as HTMLInputElement;
    expect(baseInput.placeholder).toBe('https://api.openai.com');
    expect(element('connection-panel').textContent).toContain('留空使用默认地址');
    await setSelect(ttsField<HTMLSelectElement>('provider'), 'azure');
    expect(container.ownerDocument.querySelector('[role="alertdialog"]')).toBeNull();
    expect(ttsField<HTMLSelectElement>('provider').value).toBe('azure');
    const notice = Array.from(container.querySelectorAll('[role="status"]')).find((node) =>
      node.textContent?.includes('切换为 Azure'),
    );
    expect(notice?.textContent).toBe('切换为 Azure：保留兼容配置。');
    expect(baseInput.placeholder).toBe('https://<resource>.cognitiveservices.azure.com');
    expect(element('connection-panel').textContent).toContain('Azure 无默认地址，填写资源域名');
    await waitFor(
      () => container.textContent?.includes('Azure 需要填写资源域名') || false,
      'Azure 接口地址错误',
    );
    expect(baseInput.getAttribute('aria-invalid')).toBe('true');
    expect(element('resource-editor-header').textContent).toContain('配置不完整');
  });
});

describe('TTS 上游配置 · 历史非法格式', () => {
  it('不兼容格式立即字段报错并阻止保存', async () => {
    await renderPage(
      ttsFixture({
        baseUrl: 'https://api.minimax.chat',
        typeConfig: { provider: 'minimax', format: 'opus' },
      }),
    );
    await clickTab('tab-basic');
    expect(ttsField('format').getAttribute('aria-invalid')).toBe('true');
    expect(element('tts-config-panel').textContent).toContain(
      '默认格式不受当前供应商支持，请重新选择',
    );
    await click(docEl('cluster-enabled'));
    await click(element('action-save-cluster'));
    await flush(20);
    expect(apiMocks.updateResource).not.toHaveBeenCalled();
  });
});

describe('TTS 上游配置 · Azure 资源域名必填', () => {
  it('保存失败在错误摘要定位，点击条目切到基础信息并聚焦接口地址', async () => {
    await renderPage(ttsFixture({ baseUrl: '', typeConfig: { provider: 'azure' } }));
    await clickTab('tab-basic');
    await setInput(ttsField('defaultVoice'), 'alloy');
    await click(element('action-save-cluster'));
    await flush(20);
    expect(apiMocks.updateResource).not.toHaveBeenCalled();
    expect(container.textContent).toContain('接口地址：Azure 需要填写资源域名');
    const summary = container.querySelector<HTMLElement>('[role="alert"]');
    expect(summary?.textContent).toContain('接口地址：Azure 需要填写资源域名');
    const nav = Array.from(summary?.querySelectorAll('button') ?? []).find((button) =>
      button.textContent?.includes('接口地址：Azure 需要填写资源域名'),
    );
    expect(nav).toBeTruthy();
    await act(async () => {
      nav?.click();
    });
    await flush(20);
    const baseInput = container.querySelector<HTMLInputElement>(
      '[data-connection-field="baseUrl"]',
    );
    expect(baseInput).toBeTruthy();
    await waitFor(
      () => container.ownerDocument.activeElement === baseInput,
      '点击错误条目后聚焦基础信息接口地址',
      5000,
    );
    expect(element('resource-editor-header').textContent).toContain('配置不完整');
  });
});

describe('Thinking 策略 · 回显', () => {
  it('基础信息回显三值、选项文案与 hint', async () => {
    let first = true;
    for (const value of ['auto', 'always', 'never'] as const) {
      if (first) await renderPage(fixture({ thinkingPolicy: value }));
      else await rerenderPage(fixture({ thinkingPolicy: value }));
      first = false;
      await clickTab('tab-basic');
      const select = thinkingPolicySelect();
      expect(select.value).toBe(value);
      expect(Array.from(select.options).map((item) => [item.value, item.textContent])).toEqual([
        ['auto', '跟随全局阈值（默认）'],
        ['always', '总是注入 disabled'],
        ['never', '从不注入'],
      ]);
      expect(element('connection-panel').textContent).toContain('仅对 Anthropic 上游生效');
      expect(select.getAttribute('aria-invalid')).toBeNull();
    }
  });

  it('旧资源缺失或非法 thinkingPolicy 回显 auto', async () => {
    const missing = fixture();
    delete missing.ai!.thinkingPolicy;
    await renderPage(missing);
    await clickTab('tab-basic');
    expect(thinkingPolicySelect().value).toBe('auto');
    const invalid = fixture();
    (invalid.ai as Record<string, unknown>).thinkingPolicy = 'sometimes';
    await rerenderPage(invalid);
    await clickTab('tab-basic');
    expect(thinkingPolicySelect().value).toBe('auto');
  });
});

describe('Thinking 策略 · 保存与键盘', () => {
  it('修改后保存提交 ai.thinkingPolicy 并回显服务端值', async () => {
    const saved = fixture({ thinkingPolicy: 'always' });
    apiMocks.updateResource.mockResolvedValue({ data: { resource: saved, warnings: [] } });
    await renderPage(fixture());
    await clickTab('tab-basic');
    expect(thinkingPolicySelect().value).toBe('auto');
    await setSelect(thinkingPolicySelect(), 'always');
    expect(element('editor-dirty').textContent).toBe('dirty');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '保存请求');
    expect(savedAiPayload().thinkingPolicy).toBe('always');
    await waitFor(() => element('editor-dirty').textContent === 'clean', '保存后重置');
    expect(thinkingPolicySelect().value).toBe('always');
  });

  it('保存其他字段不丢失当前策略；纯 TTS 资源同样携带', async () => {
    await renderPage(fixture({ thinkingPolicy: 'never' }));
    await clickTab('tab-mappings');
    await setInput(element<HTMLInputElement>('mapping-original-1'), 'alias-new');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '保存其他字段');
    expect(savedAiPayload().thinkingPolicy).toBe('never');
    apiMocks.updateResource.mockClear();
    await rerenderPage(ttsFixture({ typeConfig: { provider: 'openai', format: 'mp3' } }));
    await clickTab('tab-basic');
    await setSelect(thinkingPolicySelect(), 'never');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, 'TTS 保存');
    const ttsAi = savedAiPayload();
    expect(ttsAi.thinkingPolicy).toBe('never');
    expect(ttsAi.typeConfig).toMatchObject({ provider: 'openai' });
  });

  it('标签关联且可聚焦选择', async () => {
    await renderPage();
    await clickTab('tab-basic');
    const select = thinkingPolicySelect();
    expect(screen.getByLabelText('Thinking 策略')).toBe(select);
    expect(select).not.toBeDisabled();
    select.focus();
    expect(container.ownerDocument.activeElement).toBe(select);
    await setSelect(select, 'always');
    expect(select.value).toBe('always');
  });
});

describe('Thinking 策略 · 服务端字段错误', () => {
  it('422 ai.thinkingPolicy：保留选择、字段报错、切基础信息并聚焦', async () => {
    apiMocks.updateResource.mockRejectedValue(
      new ApiError({
        message: '参数错误',
        status: 422,
        fieldErrors: [{ path: 'ai.thinkingPolicy', message: '未知的 thinking 策略' }],
      }),
    );
    await renderPage(fixture({ thinkingPolicy: 'auto' }));
    await clickTab('tab-basic');
    await setSelect(thinkingPolicySelect(), 'never');
    await clickTab('tab-models');
    await click(element('action-save-cluster'));
    await waitFor(
      () => element('tab-basic').getAttribute('aria-selected') === 'true',
      '切回基础信息',
    );
    const select = thinkingPolicySelect();
    expect(select.value).toBe('never');
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('Thinking 策略：未知的 thinking 策略');
    const summaryButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Thinking 策略：未知的 thinking 策略'),
    );
    expect(summaryButton).toBeTruthy();
    await click(summaryButton as Element);
    const target = container.querySelector('[data-connection-field="thinkingPolicy"]');
    expect(target).toBeTruthy();
    await waitFor(
      () => container.ownerDocument.activeElement === target,
      '聚焦 Thinking 策略',
      5000,
    );
  });
});

describe('0 模型集群与只读标识（R1/R19）', () => {
  it('允许删除最后一个模型，确认提示 0 模型，保存提交空模型数组', async () => {
    const user = userEvent.setup();
    const single = fixture({ models: [defaultModels()[0]] });
    apiMocks.updateResource.mockResolvedValueOnce({
      data: {
        resource: { ...single, revision: 5, ai: { ...single.ai, models: [] } },
        warnings: [],
      },
    });
    await renderPage(single);
    expect(element('tab-models').textContent).toContain('模型 1');
    await user.click(element('model-more-0'));
    await user.click(await screen.findByRole('menuitem', { name: '删除模型' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(
      '移除最后一个模型后集群为 0 模型，网关不会转发；保存集群后生效。',
    );
    await user.click(within(dialog).getByRole('button', { name: '删除模型' }));
    await waitFor(() => Boolean(element('tab-models').textContent?.includes('模型 0')), '模型 0');
    expect(toastMocks.success).toHaveBeenCalledWith('模型删除成功，共 0 个');
    await click(element('action-save-cluster'));
    await waitFor(() => apiMocks.updateResource.mock.calls.length === 1, '保存请求');
    const payload = apiMocks.updateResource.mock.calls[0][1] as { ai?: { models?: unknown[] } };
    expect(payload.ai?.models).toEqual([]);
  });

  it('模型设置展示只读内部标识与固定提示', async () => {
    await renderPage();
    await click(element('action-cluster-edit-name'));
    await waitFor(() => Boolean(docQuery('cluster-settings-dialog')), '设置弹窗');
    const slug = docEl<HTMLInputElement>('cluster-settings-slug');
    expect(slug.readOnly).toBe(true);
    expect(slug.value).toBe('demo-cluster');
    expect(docEl('cluster-settings-dialog').textContent).toContain('创建后固定，不可修改。');
  });
});
