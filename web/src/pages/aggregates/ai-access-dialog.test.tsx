import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { AiAccessDialog } from './ai-access-dialog';

vi.mock('@/lib/api', () => ({ api: { aggregateLink: vi.fn() } }));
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
      thinkingPolicy: 'auto',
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

function target(resourceId: number, model: string, type: string, mapping: string) {
  return { resourceId, model, type, mapping, priority: 10, weight: 10 };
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
        target(1, 'gpt-upstream', 'chat', 'chat-a'),
        target(1, 'embed-upstream', 'embedding', 'emb-a'),
        target(99, 'gone', 'chat', 'gone'),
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
    publicPath: '/ai/demo-ai',
    hasAccessToken: true,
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
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  vi.mocked(api.aggregateLink).mockReset();
  vi.mocked(api.aggregateLink).mockResolvedValue({
    data: {
      url: 'https://deck.example.com/ai/demo-ai?token=sk-test-token-123456',
      publicPath: '/ai/demo-ai',
      kind: 'ai',
      hasAccessToken: true,
    },
  });
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.warn).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe('AI 聚合接入弹窗', () => {
  it('shows address, auth, grouped models and client snippets without internals', () => {
    renderDialog();
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(within(dialog).getByRole('heading', { name: 'AI 聚合接入' })).toBeInTheDocument();
    expect(dialog.textContent).toContain('家庭 AI 聚合');
    expect(dialog.textContent).toContain('主备 · 3 个目标 · 2 个对外名 · 健康 2/3');
    expect(dialog.textContent).toContain('/ai/demo-ai');
    expect(dialog.textContent).toContain('/ai/demo-ai/v1');
    expect(dialog.textContent).toContain('访问密钥（必填）');
    expect(dialog.textContent).toContain('客户端用 x-api-key 或 Bearer；多密钥取第一枚启用密钥。');
    expect(within(dialog).getByRole('button', { name: '复制完整链接' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '复制密钥' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '复制受保护链接' })).toBeNull();

    const models = screen.getByTestId('ai-access-models');
    const groups = [...models.querySelectorAll('h4')].map((node) => node.textContent);
    expect(groups).toEqual(['对话', '向量']);
    expect(within(models).getAllByRole('list')).toHaveLength(2);
    // 方案 B：只有已添加为目标的对外名才展示（行 mappings 的 chat-b 未添加，不列出）。
    for (const name of ['chat-a', 'emb-a']) {
      expect(models.textContent).toContain(name);
    }
    expect(models.textContent).not.toContain('chat-b');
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
    expect(snippet().textContent).toContain('/ai/demo-ai/v1');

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
    expect(dialog.textContent).toContain('聚合停用，公开地址返回 404。');
    expect(dialog.textContent).toContain('链接不可用');
    expect(dialog.textContent).toContain('启用后可用');
    for (const name of ['复制 Base URL', '复制 OpenAI Base URL', '复制完整链接', '复制密钥']) {
      expect(within(dialog).getByRole('button', { name })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name })).toHaveAttribute('title', '启用后可复制');
    }
  });
});

describe('AI 聚合接入复制完整链接', () => {
  const TOKEN = 'sk-test-token-123456';
  const URL = `https://deck.example.com/ai/demo-ai?token=${TOKEN}`;

  it('requests a server-generated link only after confirmation and never renders the token', async () => {
    renderDialog();
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).not.toContain(TOKEN);
    fireEvent.click(within(dialog).getByRole('button', { name: '复制完整链接' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(copyText).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(api.aggregateLink).toHaveBeenCalledWith(61, {}));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(URL, { sensitive: true }));
    expect(toast.success).toHaveBeenCalledWith('已复制');
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it('shows an error when link generation fails', async () => {
    vi.mocked(api.aggregateLink).mockRejectedValue(new Error('network down'));
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '复制完整链接' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(copyText).not.toHaveBeenCalled();
  });
});

describe('AI 聚合接入复制密钥', () => {
  const TOKEN = 'sk-test-token-123456';

  it('copies only the key after confirmation and never renders the token', async () => {
    renderDialog();
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).not.toContain(TOKEN);
    fireEvent.click(within(dialog).getByRole('button', { name: '复制密钥' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(api.aggregateLink).toHaveBeenCalledWith(61, {});
    expect(copyText).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: '复制密钥' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(TOKEN, { sensitive: true }));
    expect(toast.success).toHaveBeenCalledWith('复制成功');
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it('warns when the link has no token and does not open confirmation', async () => {
    vi.mocked(api.aggregateLink).mockResolvedValue({
      data: {
        url: 'https://deck.example.com/ai/demo-ai',
        publicPath: '/ai/demo-ai',
        kind: 'ai',
        hasAccessToken: false,
      },
    });
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '复制密钥' }));
    await waitFor(() =>
      expect(toast.warn).toHaveBeenCalledWith('无法读取访问密钥；请重试或先轮换密钥'),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(copyText).not.toHaveBeenCalled();
  });
});

describe('AI 聚合接入密钥状态文案', () => {
  it('all-disabled keys show 401 auth copy and disable copying', () => {
    renderDialog(aiAggregate({ hasAccessToken: false, enabledKeyCount: 0, keyCount: 1 }));
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('访问密钥（必填，全部密钥停用）');
    expect(dialog.textContent).toContain('公开请求将按鉴权失败返回 401；启用任一密钥后恢复。');
    expect(dialog.textContent).not.toContain('客户端用 x-api-key 或 Bearer');
    const button = screen.getByRole('button', { name: '复制密钥' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '没有启用的密钥');
    for (const name of ['复制链接']) {
      expect(within(dialog).getByRole('button', { name })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name })).toHaveAttribute(
        'title',
        '没有启用的密钥',
      );
    }
  });

  it('zero keys show 404 auth copy and disable copying', () => {
    renderDialog(aiAggregate({ hasAccessToken: false, enabledKeyCount: 0, keyCount: 0 }));
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('访问密钥（必填，尚未设置密钥）');
    expect(dialog.textContent).toContain('公开请求返回 404；新建并启用密钥后恢复访问。');
    expect(dialog.textContent).not.toContain('客户端用 x-api-key 或 Bearer');
    const button = screen.getByRole('button', { name: '复制密钥' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '没有启用的密钥');
    expect(within(dialog).getByRole('button', { name: '复制链接' })).toBeDisabled();
  });

  it('enabled keys show required auth copy and keep copying available', () => {
    renderDialog(aiAggregate({ hasAccessToken: true, enabledKeyCount: 1, keyCount: 2 }));
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('访问密钥（必填）');
    expect(dialog.textContent).toContain('客户端用 x-api-key 或 Bearer；多密钥取第一枚启用密钥。');
    expect(dialog.textContent).not.toContain('全部密钥停用');
    expect(dialog.textContent).not.toContain('尚未设置密钥');
    expect(screen.getByRole('button', { name: '复制密钥' })).not.toBeDisabled();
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

  it('keeps the server publicPath only; missing path shows a placeholder and disables copy', () => {
    renderDialog(aiAggregate({ publicPath: '' }));
    const dialog = screen.getByTestId('ai-access-dialog');
    expect(dialog.textContent).not.toContain('/ai/demo-ai');
    expect(dialog.textContent).toContain('暂无公开路径');
    expect(dialog.textContent).not.toContain(window.location.origin);
    for (const name of ['复制 Base URL', '复制 OpenAI Base URL']) {
      expect(within(dialog).getByRole('button', { name })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name })).toHaveAttribute('title', '暂无公开路径');
    }
  });
});
