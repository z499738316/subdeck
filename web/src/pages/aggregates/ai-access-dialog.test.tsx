import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';
import { AiAccessDialog } from './ai-access-dialog';

vi.mock('@/lib/api', () => ({ api: { aggregate: vi.fn() } }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function entry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'gpt-4o';
  return { model, mappings: [model], enabled: true, type: 'chat', ...partial };
}

function aiResource(
  id: number,
  models: AiModelEntry[],
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `ai-${id}`,
    name: `内部资源 ${id}`,
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 0,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 0,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: {
      protocol: 'openai',
      endpoints: [],
      baseUrl: 'https://api.example.com',
      model: models[0]?.model ?? '',
      models,
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      auth: 'bearer',
      allowPrivate: false,
      thinkingPolicy: '',
      hasKey: true,
      budget: {},
      pricing: {},
    },
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
    ...overrides,
  } as unknown as Resource;
}

function target(resourceId: number, model: string, type: string) {
  return { resourceId, model, type, priority: 10, weight: 10 };
}

function aiAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 61,
    slug: 'demo-ai',
    name: '家庭 AI 聚合',
    kind: 'ai',
    collection: 'default',
    config: {
      mode: 'primary_backup',
      scene: 'all',
      targets: [
        target(1, 'gpt-upstream', 'chat'),
        target(1, 'embed-upstream', 'embedding'),
        target(99, 'gone', 'chat'),
      ],
    },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '',
    createdAt: '',
    updatedAt: '',
    subscriptions: [],
    publicPath: '/cc/demo-ai',
    stats: { hasAccessToken: true },
    ...overrides,
  };
}

const resource = aiResource(1, [
  entry({ model: 'gpt-upstream', mappings: ['chat-a', 'chat-b'], type: 'chat' }),
  entry({ model: 'embed-upstream', mappings: ['emb-a'], type: 'embedding' }),
]);

function renderDialog(
  aggregate: Aggregate | null = aiAggregate(),
  options: {
    resources?: Resource[] | null;
    resourcesState?: { loading: boolean; error: boolean; retry: () => void };
  } = {},
) {
  const onOpenChange = vi.fn();
  render(
    <MemoryRouter>
      <AiAccessDialog
        open
        onOpenChange={onOpenChange}
        aggregate={aggregate}
        resources={options.resources === undefined ? [resource] : options.resources}
        resourcesState={options.resourcesState}
      />
    </MemoryRouter>,
  );
  return { onOpenChange };
}

beforeEach(() => {
  secretVault.clear();
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  vi.mocked(api.aggregate).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.warn).mockReset();
  vi.mocked(toast.error).mockReset();
});

afterEach(() => {
  secretVault.clear();
});

describe('AI 聚合接入弹窗', () => {
  it('shows address, auth, grouped models and client snippets without internals', () => {
    renderDialog();
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(within(dialog).getByRole('heading', { name: 'AI 聚合接入' })).toBeInTheDocument();
    expect(dialog.textContent).toContain('家庭 AI 聚合');
    expect(dialog.textContent).toContain('主备 · 3 个目标 · 3 个对外名 · 健康 2/3');
    expect(dialog.textContent).toContain('/cc/demo-ai');
    expect(dialog.textContent).toContain('/cc/demo-ai/v1');
    expect(dialog.textContent).toContain('访问密钥（必填，已设置）');
    expect(dialog.textContent).toContain('客户端用 x-api-key 或 Bearer');
    expect(within(dialog).getByTestId('action-copy-ai-token')).toHaveTextContent('复制密钥');
    expect(within(dialog).getByRole('button', { name: '复制密钥' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '复制完整链接' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '复制受保护链接' })).toBeNull();

    const models = screen.getByTestId('ai-access-models');
    const groups = [...models.querySelectorAll('h4')].map((node) => node.textContent);
    expect(groups).toEqual(['对话', '向量']);
    expect(within(models).getAllByRole('list')).toHaveLength(2);
    for (const name of ['chat-a', 'chat-b', 'emb-a']) {
      expect(models.textContent).toContain(name);
    }
    expect(dialog.textContent).not.toContain('gpt-upstream');
    expect(dialog.textContent).not.toContain('embed-upstream');
    expect(dialog.textContent).not.toContain('内部资源 1');
    expect(dialog.textContent).not.toContain('优先级');
    expect(dialog.textContent).not.toContain('权重');
    expect(dialog.textContent).not.toContain('网关');
  });

  it('renders three client snippets with placeholders and switches tabs', () => {
    renderDialog();
    const dialog = screen.getByTestId('ai-access-dialog');
    const snippet = () => screen.getByTestId('ai-access-snippet');
    expect(snippet().textContent).toContain('ANTHROPIC_BASE_URL');
    expect(snippet().textContent).toContain('$SUBDECK_KEY');
    expect(dialog.textContent).toContain('客户端配置');

    fireEvent.click(within(dialog).getByRole('tab', { name: 'OpenAI SDK' }));
    expect(snippet().textContent).toContain('from openai import OpenAI');
    expect(snippet().textContent).toContain('your-model');
    expect(snippet().textContent).toContain('/cc/demo-ai/v1');

    fireEvent.click(within(dialog).getByRole('tab', { name: 'curl' }));
    expect(snippet().textContent).toContain('curl');
    expect(snippet().textContent).toContain('Authorization: Bearer $SUBDECK_KEY');
  });
});

describe('AI 聚合接入复制与停用', () => {
  it('copies snippets with an aria-live result and links to AI usage', async () => {
    renderDialog();
    const dialog = screen.getByTestId('ai-access-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制 Claude Code' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0][0]).toContain('ANTHROPIC_BASE_URL');
    expect(within(dialog).getByRole('status').textContent).toContain('Claude Code已复制');
    expect(within(dialog).getByTestId('ai-access-usage')).toHaveAttribute('href', '/logs?tab=ai');
  });

  it('warns and disables copy when the aggregate is disabled', () => {
    renderDialog(aiAggregate({ enabled: false }));
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('聚合已停用，公开地址返回 404。');
    expect(dialog.textContent).toContain('链接不可用');
    expect(dialog.textContent).toContain('启用后可用');
    for (const name of ['复制 Base URL', '复制 OpenAI Base URL', '复制完整链接', '复制密钥']) {
      expect(within(dialog).getByRole('button', { name })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name })).toHaveAttribute('title', '启用后可复制');
    }
  });
});

describe('AI 聚合接入复制访问密钥', () => {
  const TOKEN = 'sk-test-token-123456';

  it('copies the vault token only after confirmation and never renders it', async () => {
    secretVault.set(aggregateSecretKey(61), TOKEN);
    renderDialog();
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).not.toContain(TOKEN);

    fireEvent.click(within(dialog).getByTestId('action-copy-ai-token'));
    expect(await screen.findByText('复制访问密钥？')).toBeInTheDocument();
    expect(
      screen.getByText('密钥可直接访问该聚合，请勿公开分享；完整值只写入剪贴板。'),
    ).toBeInTheDocument();
    expect(copyText).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(TOKEN);

    const confirm = screen.getByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: '复制密钥' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0]).toEqual([TOKEN, { sensitive: true }]);
    expect(toast.success).toHaveBeenCalledWith('已复制访问密钥');
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it('fetches the aggregate from the API when the vault is empty, then copies', async () => {
    vi.mocked(api.aggregate).mockImplementation(async (id) => {
      secretVault.set(aggregateSecretKey(id), TOKEN);
      return {} as never;
    });
    renderDialog();
    fireEvent.click(screen.getByTestId('action-copy-ai-token'));
    await waitFor(() => expect(api.aggregate).toHaveBeenCalledWith(61));

    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: '复制密钥' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(TOKEN, { sensitive: true }));
  });
});

describe('AI 聚合接入复制访问密钥：失败与读取中', () => {
  it('warns when the fetched aggregate still has no token', async () => {
    vi.mocked(api.aggregate).mockResolvedValue({} as never);
    renderDialog();
    fireEvent.click(screen.getByTestId('action-copy-ai-token'));
    await waitFor(() => expect(api.aggregate).toHaveBeenCalledWith(61));
    await waitFor(() =>
      expect(toast.warn).toHaveBeenCalledWith('无法读取访问密钥；请重试或先轮换密钥'),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(copyText).not.toHaveBeenCalled();
  });

  it('warns when reading the aggregate fails', async () => {
    vi.mocked(api.aggregate).mockRejectedValue(new Error('network down'));
    renderDialog();
    fireEvent.click(screen.getByTestId('action-copy-ai-token'));
    await waitFor(() =>
      expect(toast.warn).toHaveBeenCalledWith('无法读取访问密钥；请重试或先轮换密钥'),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('keeps the button busy and ignores repeat clicks while reading', async () => {
    let release: (value: Awaited<ReturnType<typeof api.aggregate>>) => void = () => {};
    vi.mocked(api.aggregate).mockImplementation(
      () =>
        new Promise<Awaited<ReturnType<typeof api.aggregate>>>((resolve) => {
          release = resolve;
        }) as never,
    );
    renderDialog();
    const button = screen.getByTestId('action-copy-ai-token');
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    expect(api.aggregate).toHaveBeenCalledTimes(1);
    release({} as never);
    await waitFor(() => expect(button).not.toBeDisabled());
  });
});

describe('AI 聚合接入状态', () => {
  it('shows the empty model state when no target is available', () => {
    renderDialog(aiAggregate(), { resources: [] });
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('没有可用模型。');
    expect(dialog.textContent).toContain('在编辑器中修复目标。');
    expect(screen.queryByTestId('ai-access-models')).toBeNull();
  });

  it('shows a loading state while resources are pending', () => {
    renderDialog(aiAggregate(), {
      resources: null,
      resourcesState: { loading: true, error: false, retry: vi.fn() },
    });
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(within(dialog).getByRole('status', { name: '正在加载' })).toBeInTheDocument();
    expect(screen.queryByTestId('ai-access-models')).toBeNull();
  });

  it('offers a scoped retry when resources fail', () => {
    const retry = vi.fn();
    renderDialog(aiAggregate(), {
      resources: null,
      resourcesState: { loading: false, error: true, retry },
    });
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('模型资源加载失败');
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('uses a regular mode status and per-type short names', () => {
    renderDialog(aiAggregate({ config: { ...aiAggregate().config, mode: 'regular' } }));
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('常规 · 3 个目标');
  });
});
