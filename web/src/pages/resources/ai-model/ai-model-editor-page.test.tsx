import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';
import type { ResourceEditorPageProps } from '../types';

const apiMocks = vi.hoisted(() => ({
  resourceAiBudget: vi.fn(),
  resourceUpstreamKeys: vi.fn(),
  updateResource: vi.fn(),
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
    onChange: (value: string) => void;
    ariaLabel?: string;
  }) => (
    <textarea
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

import AiModelEditorPage from '../ai-model-editor-page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function fixtureAi(): NonNullable<ResourceDetail['ai']> {
  return {
    protocol: 'openai',
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-5',
    modelType: 'chat',
    capabilities: ['text', 'stream'],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: false,
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: {
      enabled: false,
      dailyTokens: 100,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    },
    keyStrategy: 'rotate',
    pricing: {
      mode: 'usage',
      expression: '',
      input: 2,
      output: 8,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: true,
    },
  };
}

function fixture(): ResourceDetail {
  return {
    id: 2,
    slug: 'ai-demo',
    name: '演示 AI 模型',
    kind: 'ai',
    ruleType: '',
    behavior: 'ai',
    format: '',
    interval: 3600,
    description: '演示',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 0,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: fixtureAi(),
    tvbox: null,
    enabled: true,
    revision: 4,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    publicPath: '/ai/ai-demo',
    stats: {},
  } as unknown as ResourceDetail;
}

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    await flush();
    if (check()) return;
  }
  throw new Error(`等待超时：${label}`);
}

function element<T extends Element>(testId: string): T {
  const found = container.querySelector<T>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`缺少元素：${testId}`);
  return found;
}

function navButton(label: string): HTMLButtonElement {
  const nav = container.querySelector('nav[aria-label="AI 模型编辑分区"]');
  if (!nav) throw new Error('缺少分区导航');
  const button = Array.from(nav.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!button) throw new Error(`缺少分区按钮：${label}`);
  return button;
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
}

async function renderPage(reload = vi.fn(async () => undefined)): Promise<void> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <AiModelEditorPage {...({ resource: fixture(), reload } as ResourceEditorPageProps)} />
        ),
      },
    ],
    { initialEntries: ['/'] },
  );
  const tree: ReactElement = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  await act(async () => {
    root.render(tree);
  });
  await waitFor(
    () => Boolean(container.querySelector('[data-testid="page-ai-editor"]')),
    '页面渲染',
  );
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  apiMocks.resourceAiBudget.mockResolvedValue({
    budget: {
      enabled: false,
      dailyTokens: 100,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    },
    keyStrategy: 'rotate',
    usage: { dailyTokens: 0, monthlyTokens: 0 },
  });
  apiMocks.resourceUpstreamKeys.mockResolvedValue({
    strategy: 'rotate',
    max: 10,
    count: 2,
    defaultKey: { id: 'default', name: '默认密钥', mask: '****', set: true },
    items: [{ id: 11, name: '备用', mask: '******', enabled: true, weight: 50 }],
  });
  apiMocks.updateResource.mockResolvedValue({ resource: fixture(), warnings: [] });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('AI 模型编辑器页面', () => {
  it('渲染页头与模型分区，未修改时保存禁用', async () => {
    await renderPage();
    expect(container.textContent).toContain('演示 AI 模型');
    expect(container.textContent).toContain('模型与能力');
    const save = element<HTMLButtonElement>('editor-save');
    expect(save.disabled).toBe(true);
    expect(element('editor-dirty').textContent).toBe('clean');
    await click(navButton('上游连接'));
    await waitFor(
      () => Boolean(container.querySelector('[data-testid="field-model"]')),
      '上游字段',
    );
    expect((element<HTMLInputElement>('field-model') as HTMLInputElement).value).toBe('gpt-5');
    expect((element<HTMLInputElement>('field-baseUrl') as HTMLInputElement).value).toBe(
      'https://api.example.com/v1',
    );
  });

  it('已保存 Key 只显示掩码，轮换后输入框为空', async () => {
    await renderPage();
    await click(navButton('上游连接'));
    await waitFor(
      () => Boolean(container.querySelector('[aria-label="API Key 已设置，已隐藏"]')),
      '已保存 Key 掩码',
    );
    expect(container.textContent).not.toContain('sk-stored-secret');
    expect(
      Array.from(container.querySelectorAll('span')).some(
        (item) => item.textContent?.trim() === '已设置',
      ),
    ).toBe(true);
    const rotate = Array.from(container.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('轮换'),
    );
    expect(rotate).toBeTruthy();
    await click(rotate as HTMLButtonElement);
    const input = await waitForElement<HTMLInputElement>('input#field-apiKey', '轮换输入框');
    expect(input.value).toBe('');
    expect(input.type).toBe('password');
    expect(container.textContent).not.toContain('sk-stored-secret');
  });
});

describe('AI 模型编辑器页面 · 发布与保存', () => {
  it('发布分区展示无 token 的公开地址，保存提交更新 payload 并重载', async () => {
    const reload = vi.fn(async () => undefined);
    await renderPage(reload);
    await click(navButton('发布'));
    await waitFor(() => Boolean(container.textContent?.includes('/ai/ai-demo')), '公开地址');
    await setInput(element<HTMLInputElement>('field-name'), '  新模型名  ');
    const save = element<HTMLButtonElement>('editor-save');
    await waitFor(() => !save.disabled, '保存按钮启用');
    expect(element('editor-dirty').textContent).toBe('dirty');
    await click(save);
    await waitFor(() => apiMocks.updateResource.mock.calls.length > 0, '调用更新接口');
    const [id, payload] = apiMocks.updateResource.mock.calls[0] as [
      number,
      Record<string, unknown>,
    ];
    expect(id).toBe(2);
    expect(payload.name).toBe('新模型名');
    expect(payload.revision).toBe(4);
    expect(payload.ai).toMatchObject({ baseUrl: 'https://api.example.com/v1', model: 'gpt-5' });
    await waitFor(() => reload.mock.calls.length > 0, '重载资源');
    expect(toastMocks.success).toHaveBeenCalledWith('AI 模型已保存');
  });
});

async function waitForElement<T extends Element>(selector: string, label: string): Promise<T> {
  let found: T | null = null;
  await waitFor(() => {
    found = container.querySelector<T>(selector);
    return Boolean(found);
  }, label);
  if (!found) throw new Error(`缺少元素：${label}`);
  return found;
}
