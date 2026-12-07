import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { AggregateCard } from './aggregate-card';

vi.mock('@/lib/api', () => ({
  api: { aggregateLink: vi.fn() },
}));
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
    name: `AI 资源 ${id}`,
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
    id: 51,
    slug: 'demo-ai',
    name: '家庭 AI 聚合',
    kind: 'ai',
    collection: 'default',
    description: '家庭 AI 聚合说明',
    config: {
      mode: 'primary_backup',
      scene: 'all',
      targets: [target(1, 'gpt-4o', 'chat'), target(1, 'text-embedding-3', 'embedding')],
    },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    subscriptions: [],
    publicPath: '/ai/demo-ai',
    hasAccessToken: true,
    stats: { hasAccessToken: true },
    ...overrides,
  } as Aggregate;
}

const chatResource = aiResource(1, [
  entry({ model: 'gpt-4o', mappings: ['gpt-4o', 'chat-fast'], type: 'chat' }),
  entry({ model: 'text-embedding-3', mappings: ['emb-small'], type: 'embedding' }),
]);
const disabledResource = aiResource(
  2,
  [entry({ model: 'gpt-4o-mini', mappings: ['chat-mini'], type: 'chat' })],
  { enabled: false },
);

function cardElement(aggregate: Aggregate, resources?: Resource[] | null) {
  return render(
    <MemoryRouter>
      <AggregateCard
        aggregate={aggregate}
        resources={resources}
        onEdit={vi.fn()}
        onFormats={vi.fn()}
        onTvboxCheck={vi.fn()}
        onAiInfo={vi.fn()}
        onDelete={vi.fn()}
        onToggle={vi.fn()}
      />
    </MemoryRouter>,
  );
}

/** [label, value] 列表，顺序与卡片数据区一致。 */
function renderAiCard(overrides: Partial<ComponentProps<typeof AggregateCard>> = {}) {
  return render(
    <MemoryRouter>
      <AggregateCard
        aggregate={aiAggregate()}
        resources={[chatResource]}
        onEdit={vi.fn()}
        onFormats={vi.fn()}
        onTvboxCheck={vi.fn()}
        onAiInfo={vi.fn()}
        onDelete={vi.fn()}
        onToggle={vi.fn()}
        {...overrides}
      />
    </MemoryRouter>,
  );
}

function factsOf(aggregateId: number): Array<[string, string]> {
  const facts = screen.getByTestId(`card-facts-${aggregateId}`);
  return Array.from(facts.querySelectorAll('div')).map((item) => [
    item.querySelector('dt')?.textContent ?? '',
    item.querySelector('dd')?.textContent ?? '',
  ]);
}

function findDialog(title: string) {
  return waitFor(() => {
    const dialog = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"]')].find(
      (candidate) => candidate.textContent?.includes(title),
    );
    expect(dialog).toBeTruthy();
    return dialog!;
  });
}

beforeEach(() => {
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  vi.mocked(api.aggregateLink).mockReset();
  vi.mocked(api.aggregateLink).mockResolvedValue({
    data: {
      url: 'https://deck.example.com/ai/demo-ai?token=card-token',
      publicPath: '/ai/demo-ai',
      kind: 'ai',
      hasAccessToken: true,
    },
  });
});

describe('AI 聚合卡片内容', () => {
  it('shows the two-line description, three-cell facts and the health progress bar', () => {
    cardElement(aiAggregate(), [chatResource]);
    const card = screen.getByTestId('card-ai-51');
    expect(card.getAttribute('aria-label')).toBe('家庭 AI 聚合 聚合');
    expect(card.textContent).toContain('AI 聚合');
    expect(card.textContent).toContain('受保护');
    expect(card.textContent).toContain('家庭 AI 聚合');
    expect(card.textContent).toContain('/ai/demo-ai');
    expect(card.querySelector('[title="/ai/demo-ai"]')).not.toBeNull();

    // 描述两行：第 1 行描述，第 2 行模式。
    const desc = card.querySelector('[data-slot="desc"]')!;
    const lines = Array.from(desc.children);
    expect(lines).toHaveLength(2);
    expect(lines[0].textContent).toBe('家庭 AI 聚合说明');
    expect(lines[1].textContent).toBe('主备');

    // 数据区 1 行 3 格：目标 / 对外名 / 健康。
    expect(factsOf(51)).toEqual([
      ['目标', '2'],
      ['对外名', '3'],
      ['健康', '2/2'],
    ]);
    const progress = within(card).getByTestId('card-facts-51-progress');
    expect(progress).toHaveAttribute('aria-hidden');
    expect(progress.className).toContain('bg-success');
    expect(card.textContent).not.toContain('权重');
    expect(card.textContent).not.toContain('gpt-4o');
    expect(card.textContent).not.toContain('text-embedding-3');
  });

  it('keeps exactly copy + access on the left and delete/edit on the right', () => {
    const onAiInfo = vi.fn();
    renderAiCard({ onAiInfo });
    const card = screen.getByTestId('card-ai-51');
    const actions = within(card).getByTestId('card-actions-51');
    const left = actions.querySelector('.sd-card-actions-left')!;
    const right = actions.querySelector('.sd-card-actions-right')!;
    expect(
      [...left.querySelectorAll('[data-testid]')].map((node) => node.getAttribute('data-testid')),
    ).toEqual(['action-copy-51', 'action-keys-51', 'action-access-ai-51']);
    expect([...right.children].map((node) => node.getAttribute('data-testid'))).toEqual([
      'action-delete-51',
      'action-edit-51',
    ]);
    expect(card.querySelector('[data-testid^="action-connect-"]')).toBeNull();
    expect(card.querySelector('[data-testid^="action-gateway-"]')).toBeNull();
    within(card).getByTestId('action-access-ai-51').click();
    expect(onAiInfo).toHaveBeenCalledWith(expect.objectContaining({ id: 51 }));
  });

  it('uses 常规 in the description when the aggregate is regular', () => {
    cardElement(aiAggregate({ config: { ...aiAggregate().config, mode: 'regular' } }), [
      chatResource,
    ]);
    const desc = screen.getByTestId('card-ai-51').querySelector('[data-slot="desc"]')!;
    expect(desc.children[1].textContent).toBe('常规');
  });
});

describe('AI 聚合卡片资源状态', () => {
  it('shows — for names/health while resources are not ready and explains why', () => {
    cardElement(aiAggregate());
    const card = screen.getByTestId('card-ai-51');
    const desc = card.querySelector('[data-slot="desc"]')!;
    expect(desc.textContent).toContain('家庭 AI 聚合说明');
    expect(desc.textContent).toContain('主备');
    expect(desc.getAttribute('title')).toContain('模型资源加载中');
    expect(factsOf(51)).toEqual([
      ['目标', '2'],
      ['对外名', '—'],
      ['健康', '—'],
    ]);
    expect(within(card).queryByTestId('card-facts-51-progress')).toBeNull();
  });

  it('does not fake statistics when resources fail to load', () => {
    renderAiCard({
      resources: null,
      resourcesState: { loading: false, error: true, retry: vi.fn() },
    });
    const card = screen.getByTestId('card-ai-51');
    const desc = card.querySelector('[data-slot="desc"]')!;
    expect(desc.getAttribute('title')).toContain('模型资源加载失败');
    expect(factsOf(51)).toEqual([
      ['目标', '2'],
      ['对外名', '—'],
      ['健康', '—'],
    ]);
    expect(within(card).queryByTestId('card-facts-51-progress')).toBeNull();
  });
});

describe('AI 聚合卡片空目标与健康', () => {
  it('shows no targets and 无可用目标 for an empty target list', () => {
    cardElement(aiAggregate({ config: { mode: 'primary_backup', targets: [] } }), [chatResource]);
    const card = screen.getByTestId('card-ai-51');
    expect(factsOf(51)).toEqual([
      ['目标', '0'],
      ['对外名', '0'],
      ['健康', '—'],
    ]);
    expect(card.textContent).toContain('无可用目标');
    expect(within(card).queryByTestId('card-facts-51-progress')).toBeNull();
  });

  it('marks all unavailable targets with 0/N and 无可用目标', () => {
    cardElement(
      aiAggregate({
        config: { mode: 'primary_backup', targets: [target(2, 'gpt-4o-mini', 'chat')] },
      }),
      [disabledResource],
    );
    const card = screen.getByTestId('card-ai-51');
    expect(factsOf(51)).toEqual([
      ['目标', '1'],
      ['对外名', '1'],
      ['健康', '0/1'],
    ]);
    expect(card.textContent).toContain('无可用目标');
    // 健康为 0 时进度条宽度为 0，契约规定 <=0 不画条，数值 0/1 始终可见。
    expect(within(card).queryByTestId('card-facts-51-progress')).toBeNull();
  });
});

describe('AI 聚合卡片第一行到期徽标（AC-02）', () => {
  const NOW = Date.parse('2026-11-30T10:00:00.000Z');
  const DAY = 86_400_000;

  it('启用且未到期：类型徽标仍第一，受保护压缩为钥匙图标，倒计时可见', () => {
    renderAiCard({
      now: NOW,
      aggregate: aiAggregate({ expiresAt: new Date(NOW + 30 * DAY - 1000).toISOString() }),
    });
    const card = screen.getByTestId('card-ai-51');
    const head = card.querySelector('[data-slot="head"]')!;
    expect(head.textContent).toContain('AI 聚合');
    expect(head.textContent).toContain('30 天后到期');
    const typeBadge = head.querySelector('[title="AI 聚合 · 受保护"]')!;
    expect(typeBadge).not.toBeNull();
    expect(typeBadge.querySelector('.sr-only')?.textContent).toBe('受保护');
    expect(typeBadge.querySelector('svg')).not.toBeNull();
    expect(head.textContent.match(/受保护/g)).toHaveLength(1);
    expect(screen.getByTestId('card-expiry-51').getAttribute('aria-live')).toBe('off');
  });

  it('已到期：到期停止、开关按关渲染，健康状态行逻辑不变', () => {
    renderAiCard({
      now: NOW,
      aggregate: aiAggregate({ expiresAt: new Date(NOW - 1000).toISOString() }),
    });
    const card = screen.getByTestId('card-ai-51');
    expect(within(card).getByTestId('card-expiry-51').textContent).toBe('到期停止');
    expect(within(card).getByRole('switch')).not.toBeChecked();
    expect(within(card).getByRole('switch')).toHaveAttribute('aria-label', '启用聚合 家庭 AI 聚合');
    // AI 卡状态行沿用健康逻辑（AC-20），到期只体现在第一行与开关。
    const meta = card.querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('已发布');
    expect(meta.textContent).toContain('更新于');
    // 健康数据区仍按现状显示。
    expect(factsOf(51)).toEqual([
      ['目标', '2'],
      ['对外名', '3'],
      ['健康', '2/2'],
    ]);
  });

  it('停用且未到期：不显示到期徽标，沿用受保护文字徽标', () => {
    renderAiCard({
      now: NOW,
      aggregate: aiAggregate({ enabled: false, expiresAt: new Date(NOW + DAY).toISOString() }),
    });
    expect(screen.queryByTestId('card-expiry-51')).toBeNull();
    const head = screen.getByTestId('card-ai-51').querySelector('[data-slot="head"]')!;
    expect(head.textContent).toContain('受保护');
  });
});

describe('AI 聚合卡片停用与复制', () => {
  it('shows 停用 / 链接不可用 without hiding the card', () => {
    cardElement(aiAggregate({ enabled: false }), [chatResource]);
    const card = screen.getByTestId('card-ai-51');
    expect(card.textContent).toContain('停用');
    expect(card.textContent).not.toContain('已停用');
    expect(card.textContent).toContain('链接不可用');
    expect(within(card).getByRole('switch')).toHaveAttribute('aria-label', '启用聚合 家庭 AI 聚合');
  });

  it('confirms before copying a server-generated protected link and never renders the token', async () => {
    cardElement(aiAggregate(), [chatResource]);
    const card = screen.getByTestId('card-ai-51');
    within(card).getByTestId('action-copy-51').click();
    const dialog = await findDialog('复制受保护的链接？');
    expect(card.innerHTML).not.toContain('card-token');
    const confirm = [...dialog.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('复制链接'),
    )!;
    confirm.click();
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(api.aggregateLink).toHaveBeenCalledWith(51, {});
    expect(vi.mocked(copyText).mock.calls[0][0]).toContain('/ai/demo-ai?token=card-token');
  });
});
