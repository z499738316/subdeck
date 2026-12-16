import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { ResourceCard, type ResourceCardHandlers } from './resource-card';

const baseResource: ResourceSummary = {
  id: 101,
  slug: 'demo-deck',
  name: '资源 A',
  kind: 'raw',
  ruleType: '',
  description: '演示用通用文件',
  sourceUrl: '',
  sourceAutoUpdate: false,
  sourceError: '',
  ai: null,
  tvbox: null,
  enabled: true,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  stats: {},
};

const aiResource: ResourceSummary = {
  ...baseResource,
  id: 202,
  slug: 'demo-ai',
  name: 'AI 模型 A',
  kind: 'ai_model',
  ai: {
    protocol: 'anthropic',
    endpoints: [
      { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { name: 'OpenAI', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      { name: 'Responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
      {
        name: 'Responses Compact',
        type: 'openai-response-compact',
        path: '/v1/responses/compact',
        method: 'POST',
      },
      { name: 'demo-long-endpoint', type: 'demo-long-endpoint', path: '/v1/demo', method: 'POST' },
    ],
    baseUrl: 'https://api.example.com',
    model: 'demo-model',
    models: [
      {
        model: 'demo-model-upstream',
        mappings: ['demo-model'],
        enabled: true,
        type: '',
        endpoints: [
          { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
          { name: 'OpenAI', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
          { name: 'Responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
          {
            name: 'Responses Compact',
            type: 'openai-response-compact',
            path: '/v1/responses/compact',
            method: 'POST',
          },
          {
            name: 'demo-long-endpoint',
            type: 'demo-long-endpoint',
            path: '/v1/demo',
            method: 'POST',
          },
        ],
      },
    ],
    modelType: 'chat',
    typeConfig: {},
    limits: {},
    auth: 'none',
    thinkingPolicy: 'auto',
    hasKey: false,
    pricing: {},
  },
};

const sourceResource: ResourceSummary = {
  ...baseResource,
  id: 303,
  slug: 'demo-source',
  name: '来源资源 B',
  sourceUrl: 'https://upstream.example/demo.txt',
  sourceAutoUpdate: true,
};

function makeHandlers(): ResourceCardHandlers {
  return {
    onToggle: vi.fn(),
    onDuplicate: vi.fn(),
    onSync: vi.fn(),
    onDelete: vi.fn(),
    onAvailability: vi.fn(),
  };
}

function renderCard(
  resource: ResourceSummary = baseResource,
  handlers: ResourceCardHandlers = makeHandlers(),
) {
  const view = render(
    <MemoryRouter>
      <ResourceCard resource={resource} handlers={handlers} />
    </MemoryRouter>,
  );
  return { ...view, handlers };
}

describe('ResourceCard 不再提供资源发布操作', () => {
  it('没有复制公开/受保护链接、接入与受保护/密钥徽标', () => {
    renderCard(aiResource);
    expect(screen.queryByTestId('action-copy-link-202')).toBeNull();
    expect(screen.queryByTestId('action-access-202')).toBeNull();
    expect(screen.queryByRole('button', { name: /复制公开链接|复制受保护链接/ })).toBeNull();
    expect(screen.queryByText('受保护')).toBeNull();
    expect(screen.queryByText('密钥已配置')).toBeNull();
    expect(document.body.textContent).not.toContain('复制链接');
  });

  it('列表卡不再提供「去聚合发布」入口', () => {
    renderCard();
    expect(screen.queryByTestId('action-aggregate-101')).toBeNull();
    expect(screen.queryByRole('link', { name: /去聚合发布/ })).toBeNull();
  });

  it('非 AI 卡的副标题显示来源与类型，不展示资源公开路径', () => {
    renderCard();
    const path = screen.getByTitle('自定义 · RAW');
    expect(path.tagName).toBe('P');
    expect(path.textContent).toBe('自定义 · RAW');
    expect(document.body.textContent).not.toContain('/raw/demo-deck.txt');
  });

  it('AI 卡路径槽只显示 base host（host+path、无 query），不是公开链接', () => {
    const first = renderCard(aiResource);
    const path = screen.getByTitle('api.example.com');
    expect(path.textContent).toBe('api.example.com');
    expect(screen.queryByText('公开链接请在聚合中创建')).toBeNull();
    first.unmount();

    // R6：完整 baseUrl 的 query（?key=SECRET）不得进入卡片文本或 title。
    const secret = aiWith({ baseUrl: 'https://api.example.test/v1?key=SECRET' });
    renderCard(secret);
    const card = screen.getByTestId('card-ai_model-202');
    expect(card.textContent).toContain('api.example.test/v1');
    expect(card.textContent).not.toContain('key=');
    expect(card.innerHTML).not.toContain('SECRET');
    const titles = Array.from(card.querySelectorAll('[title]')).map((node) =>
      node.getAttribute('title'),
    );
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) expect(title).not.toContain('SECRET');
  });
});

describe('ResourceCard 统一卡外框与槽位', () => {
  it('使用 CardShell 固定外框：article / sd-card / 自动高度 / 标题非链接', () => {
    renderCard();
    const card = screen.getByTestId('card-raw-101');
    expect(card.tagName).toBe('ARTICLE');
    expect(card.getAttribute('aria-label')).toBe('资源 A 资源');
    expect(card.getAttribute('data-kind')).toBe('raw');
    for (const expected of ['sd-card', 'sd-card-paper', 'rounded-md', 'border-border-soft']) {
      expect(card.className, expected).toContain(expected);
    }
    expect(card.className).not.toContain('rounded-lg');
    expect(card.className).not.toContain('shadow-panel');
    expect(card.className).not.toContain('min-h-[180px]');
    expect(card.className).not.toContain('md:min-h-[200px]');
    expect(card.className).not.toContain('p-3');
    expect(card.className).not.toContain('gap-1.5');

    const title = screen.getByRole('heading', { level: 2, name: '资源 A' });
    expect(title.className).toContain('truncate');
    expect(title.getAttribute('title')).toBe('资源 A');
    expect(title.querySelector('a')).toBeNull();

    const desc = screen.getByText(/演示用通用文件/);
    expect(desc.closest('.sd-card-desc')?.className).toContain('sd-card-desc');

    const meta = card.querySelector('.sd-card-meta') as HTMLElement;
    expect(meta).not.toBeNull();
    expect(meta.className).toContain('sd-card-meta');
    expect(meta.textContent).toContain('启用');
    expect(meta.textContent).not.toContain('已启用');
    expect(meta.textContent).not.toContain('已发布');
    expect(card.textContent).toContain('0 行');
    const facts = screen.getByTestId('card-facts-101');
    expect(facts.textContent).toContain('行');
    expect(facts.textContent).toContain('0');
  });

  it('类型徽标显示中文类型，规则子类型用独立 Badge（不再显示大写代码）', () => {
    const ruleResource: ResourceSummary = {
      ...baseResource,
      id: 404,
      slug: 'demo-rule',
      name: '代理规则 A',
      kind: 'rules',
      ruleType: 'proxy',
    };
    renderCard(ruleResource);
    const card = screen.getByTestId('card-rules-404');
    const head = card.firstElementChild as HTMLElement;
    const badges = Array.from(head.firstElementChild?.children ?? []);
    expect(badges.map((node) => node.textContent)).toEqual(['规则', '代理规则']);
    expect(head.textContent).not.toContain('RULE');
    expect(head.textContent).not.toContain('PROXY');
    expect(badges[0].getAttribute('title')).toBe('rules');
  });
});

describe('ResourceCard 头部与操作区', () => {
  it('开关在头部右侧，顶部徽标不超过 3 个', async () => {
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(aiResource, handlers);

    const card = screen.getByTestId('card-ai_model-202');
    const head = card.firstElementChild as HTMLElement;
    expect(head.className).toContain('h-[var(--sd-card-head-h)]');
    const toggle = screen.getByTestId('action-toggle-202');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveAttribute('aria-label', '停用资源 AI 模型 A');
    expect(head.contains(toggle)).toBe(true);
    const rightSlot = toggle.parentElement as HTMLElement;
    expect(rightSlot.className).toContain('size-10');
    expect(head.lastElementChild).toBe(rightSlot);

    const leftSlot = head.firstElementChild as HTMLElement;
    const badges = Array.from(leftSlot.children);
    expect(badges.length).toBeGreaterThan(0);
    expect(badges.length).toBeLessThanOrEqual(3);
    expect(leftSlot.textContent).toContain('AI 模型');
    expect(leftSlot.textContent).not.toContain('AI/CHAT');
    expect(leftSlot.textContent).not.toContain('受保护');
    expect(leftSlot.textContent).not.toContain('密钥已配置');

    await user.click(toggle);
    expect(handlers.onToggle).toHaveBeenCalledWith(aiResource);
  });

  it('操作区左内容、右删除与编辑，编辑为 icon-only 且最右', () => {
    renderCard();
    const actions = screen.getByTestId('card-actions-101');
    expect(actions.className).toContain('sd-card-actions');
    const left = actions.querySelector('.sd-card-actions-left') as HTMLElement;
    const right = actions.querySelector('.sd-card-actions-right') as HTMLElement;
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left.contains(screen.getByTestId('action-more-resource-101'))).toBe(true);
    expect(left.querySelector('[data-testid="action-aggregate-101"]')).toBeNull();
    expect(left.querySelector('[data-testid="action-copy-link-101"]')).toBeNull();
    expect(left.querySelector('[data-testid="action-access-101"]')).toBeNull();
    expect(left.querySelector('[data-testid="action-availability-101"]')).toBeNull();

    const deleteButton = screen.getByTestId('action-delete-101');
    const edit = screen.getByTestId('action-edit-resource-101');
    expect(right.children).toHaveLength(2);
    expect(right.firstElementChild).toBe(deleteButton);
    expect(right.lastElementChild).toBe(edit);
    expect(edit.getAttribute('href')).toBe('/r/101');
    expect(edit.getAttribute('aria-label')).toBe('编辑资源 资源 A');
    expect(edit.getAttribute('title')).toBe('编辑资源 资源 A');
    expect(edit.textContent).toBe('');
    const icon = edit.querySelector('svg') as SVGElement;
    expect(icon).not.toBeNull();
    expect(icon.getAttribute('class')).toContain('size-4');
    expect(edit.className).toContain('max-lg:w-[var(--tap-min)]');
    expect(edit.className).toContain('max-lg:h-[var(--tap-min)]');
  });
});

describe('ResourceCard 触控目标', () => {
  it('顶部开关提供 40×40 命中区，轨道视觉尺寸保持 36×20', () => {
    renderCard();
    const toggle = screen.getByTestId('action-toggle-101');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle.className).toContain('size-[var(--tap-min)]');
    const track = toggle.firstElementChild as HTMLElement;
    expect(track.className).toContain('h-[22px]');
    expect(track.className).toContain('w-[40px]');
  });

  it('启停 pending 时 Switch 禁用并标记 aria-busy，命中区仍为 40', () => {
    renderCard(baseResource, { ...makeHandlers(), togglingId: 101 });
    const toggle = screen.getByTestId('action-toggle-101');
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-busy', 'true');
    expect(toggle.className).toContain('size-[var(--tap-min)]');
    const track = toggle.firstElementChild as HTMLElement;
    expect(track.className).toContain('h-[22px]');
    expect(track.className).toContain('w-[40px]');
  });
});

describe('ResourceCard 类型操作', () => {
  it('AI 卡提供可用性，raw 卡只有更多；列表卡都没有聚合发布', () => {
    renderCard(aiResource);
    const actions = screen.getByTestId('card-actions-202');
    const left = actions.querySelector('.sd-card-actions-left') as HTMLElement;
    expect(left.querySelector('[data-testid="action-availability-202"]')).not.toBeNull();
    expect(left.querySelector('[data-testid="action-aggregate-202"]')).toBeNull();
    expect(left.querySelector('[data-testid="action-access-202"]')).toBeNull();
    expect(screen.getByTestId('action-availability-202').getAttribute('aria-label')).toBe(
      '查看可用性 AI 模型 A',
    );
  });

  it('raw 卡左侧只保留更多菜单，没有聚合发布', () => {
    renderCard();
    const actions = screen.getByTestId('card-actions-101');
    const left = actions.querySelector('.sd-card-actions-left') as HTMLElement;
    expect(left.children).toHaveLength(1);
    expect(left.firstElementChild).toBe(screen.getByTestId('action-more-resource-101'));
  });

  it('删除/编辑/开关/更多的可访问名都包含对象名或目标', () => {
    renderCard();
    expect(screen.getByTestId('action-delete-101').getAttribute('aria-label')).toBe(
      '删除资源 资源 A',
    );
    expect(screen.getByTestId('action-edit-resource-101').getAttribute('aria-label')).toBe(
      '编辑资源 资源 A',
    );
    expect(screen.getByTestId('action-toggle-101').getAttribute('aria-label')).toBe(
      '停用资源 资源 A',
    );
    expect(screen.getByTestId('action-more-resource-101').getAttribute('aria-label')).toBe(
      '更多操作：资源 A',
    );
    expect(screen.queryByTestId('action-aggregate-101')).toBeNull();
  });
});

describe('ResourceCard 更多菜单', () => {
  it('无来源时只提供创建副本，点击调用 onDuplicate', async () => {
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(baseResource, handlers);

    await user.click(screen.getByTestId('action-more-resource-101'));
    const items = await screen.findAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0].textContent?.trim()).toBe('创建副本');
    await user.click(items[0]);
    expect(handlers.onDuplicate).toHaveBeenCalledWith(baseResource);
    expect(handlers.onSync).not.toHaveBeenCalled();
  });

  it('有来源时菜单仍只有创建副本，不再提供从来源更新', async () => {
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(sourceResource, handlers);

    await user.click(screen.getByTestId('action-more-resource-303'));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent?.trim())).toEqual(['创建副本']);
    expect(screen.queryByRole('menuitem', { name: /从来源更新/ })).toBeNull();
    expect(handlers.onSync).not.toHaveBeenCalled();
  });
});

describe('ResourceCard 同步入口', () => {
  it('有来源时渲染可见同步按钮，可访问名含同步与资源名，title 为同步', () => {
    renderCard(sourceResource);
    const sync = screen.getByTestId('action-sync-resource-303');
    expect(sync.getAttribute('aria-label')).toBe('同步 来源资源 B');
    expect(sync.getAttribute('title')).toBe('同步');
    expect(sync.querySelector('svg')).not.toBeNull();
  });

  it('无来源时不渲染同步按钮（不是禁用）', () => {
    renderCard(baseResource);
    expect(screen.queryByTestId('action-sync-resource-101')).toBeNull();
    expect(screen.queryByRole('button', { name: /同步/ })).toBeNull();
  });

  it('点击同步按钮调用 onSync', async () => {
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(sourceResource, handlers);
    await user.click(screen.getByTestId('action-sync-resource-303'));
    expect(handlers.onSync).toHaveBeenCalledWith(sourceResource);
  });

  it('同步中本卡 spinner 且禁用；其他卡同步按钮全局禁用', () => {
    const own = renderCard(sourceResource, { ...makeHandlers(), syncingId: 303 });
    const ownButton = screen.getByTestId('action-sync-resource-303');
    expect(ownButton).toBeDisabled();
    expect(ownButton).toHaveAttribute('aria-busy', 'true');
    expect(ownButton.querySelector('.animate-spin')).not.toBeNull();
    own.unmount();

    renderCard(sourceResource, { ...makeHandlers(), syncingId: 999 });
    const other = screen.getByTestId('action-sync-resource-303');
    expect(other).toBeDisabled();
    expect(other).not.toHaveAttribute('aria-busy');
  });
});

describe('ResourceCard 状态去「已」', () => {
  it('启用时状态 chip 为「启用」，停用时为「停用」', () => {
    renderCard();
    const meta = document.querySelector('.sd-card-meta') as HTMLElement;
    expect(meta.textContent).toContain('启用');
    expect(meta.textContent).not.toContain('已启用');
    expect(meta.getAttribute('title')).toMatch(/^启用 · 更新于 /);
  });

  it('停用状态的 chip 与 title 不出现「已」', () => {
    const disabled: ResourceSummary = { ...baseResource, id: 106, enabled: false };
    renderCard(disabled);
    const meta = document.querySelector('.sd-card-meta') as HTMLElement;
    expect(meta.textContent).toContain('停用');
    expect(meta.textContent).not.toContain('已停用');
    expect(meta.getAttribute('title')).toContain('停用');
    expect(meta.getAttribute('title')).not.toContain('已停用');
  });
});

function aiWith(
  ai: Partial<NonNullable<ResourceSummary['ai']>>,
  overrides: Partial<ResourceSummary> = {},
): ResourceSummary {
  return {
    ...aiResource,
    ...overrides,
    ai: { ...(aiResource.ai ?? {}), ...ai },
  };
}

function cardMeta(resource: ResourceSummary): HTMLElement {
  renderCard(resource);
  return screen.getByTestId(`card-ai_model-${resource.id}`);
}

describe('ResourceCard 元信息', () => {
  it('长端点并入单行元信息，不再有旧徽标 testid', () => {
    renderCard(aiResource);
    expect(screen.queryByTestId('endpoint-badge-202')).not.toBeInTheDocument();
    const card = screen.getByTestId('card-ai_model-202') as HTMLElement;
    expect(card.textContent).toContain(
      'Anthropic / OpenAI / Responses / Responses Compact / demo-long-endpoint',
    );
    expect(card.textContent).toContain('1 个模型 · 1 个对外名');
    expect(card.textContent).toContain('对话');
    expect(card.textContent).not.toContain('能力');
    const facts = screen.getByTestId('card-facts-202');
    expect(facts.textContent).toContain('模型');
    expect(facts.textContent).toContain('对外名');
    expect(facts.textContent).toContain('端点');
  });

  it('N=1 显示模型数与对外名数，端点只出现一次且统计在元信息最前', () => {
    const resource = aiWith({});
    const meta = cardMeta(resource);
    expect(meta.textContent).toContain('1 个模型 · 1 个对外名');
    expect(meta.textContent).not.toContain('demo-model-upstream');
    expect(
      meta.textContent?.split(
        'Anthropic / OpenAI / Responses / Responses Compact / demo-long-endpoint',
      ),
    ).toHaveLength(2);
    expect(screen.getByTestId('card-facts-202').textContent).toContain('1');
  });
});

describe('ResourceCard AI 多模型元信息', () => {
  it('N=2 显示模型数与对外名数，类型摘要显示多种类型', () => {
    const meta = cardMeta(
      aiWith({
        models: [
          { model: 'glm-up', mappings: ['glm-4.6'], type: 'chat', enabled: true },
          { model: 'embed-up', mappings: ['embed'], type: 'embedding', enabled: true },
        ],
      }),
    );
    expect(meta.textContent).toContain('2 个模型 · 2 个对外名');
    expect(meta.textContent).not.toContain('glm-4.6');
    expect(meta.textContent).toContain('对话 / 向量');
  });

  it('全部停用时追加标记，未配置模型时不显示 0 个模型', () => {
    const disabled = cardMeta(
      aiWith({
        models: [
          { model: 'a', mappings: ['a1'], type: 'chat', enabled: false },
          { model: 'b', mappings: ['b1'], type: 'embedding', enabled: false },
        ],
      }),
    );
    expect(disabled.textContent).toContain('2 个模型 · 2 个对外名（全部停用）');

    const empty = cardMeta(aiWith({ model: '', models: [] }, { id: 203 }));
    expect(empty.textContent).toContain('未配置模型');
    expect(empty.textContent).not.toContain('0 个模型');
  });

  it('不显示能力与资源级计费', () => {
    const meta = cardMeta(aiWith({ typeConfig: { old: true } }));
    expect(meta.textContent).not.toContain('能力');
    expect(meta.textContent).not.toContain('计费');
  });
});

describe('ResourceCard 事实区按类型 3 项', () => {
  it('代理规则/书源/TVBox/OPML 都渲染 3 项真实事实', () => {
    const proxy: ResourceSummary = {
      ...baseResource,
      id: 501,
      name: '代理规则 A',
      kind: 'rules',
      ruleType: 'proxy',
      format: 'yaml',
      stats: { entries: 3, bytes: 1024 },
    };
    const proxyView = renderCard(proxy);
    expect(proxyView.getByTestId('card-facts-501').textContent).toContain('条目');
    expect(proxyView.getByTestId('card-facts-501').textContent).toContain('3');
    expect(proxyView.getByTestId('card-facts-501').textContent).toContain('YAML');
    expect(proxyView.getByTestId('card-facts-501').textContent).toContain('大小');
    proxyView.unmount();

    const book: ResourceSummary = {
      ...baseResource,
      id: 502,
      name: '书源合集 A',
      kind: 'legado_book_source',
      stats: { bookSources: 8, duplicates: 0, bytes: 2048 },
    };
    const bookView = renderCard(book);
    for (const text of ['书源', '8', '重复', '0', '大小']) {
      expect(bookView.getByTestId('card-facts-502').textContent).toContain(text);
    }
    bookView.unmount();

    const tvbox: ResourceSummary = {
      ...baseResource,
      id: 503,
      name: 'TVBox A',
      kind: 'tvbox_json',
      stats: { sites: 4, lives: 0, bytes: 100 },
    };
    const tvboxView = renderCard(tvbox);
    for (const text of ['站点', '4', '直播', '0', '大小']) {
      expect(tvboxView.getByTestId('card-facts-503').textContent).toContain(text);
    }
    tvboxView.unmount();

    const opml: ResourceSummary = {
      ...baseResource,
      id: 504,
      name: 'OPML A',
      kind: 'opml',
      stats: { feeds: 5, categories: 0, bytes: 100 },
    };
    const opmlView = renderCard(opml);
    for (const text of ['订阅', '5', '分类', '0', '大小']) {
      expect(opmlView.getByTestId('card-facts-504').textContent).toContain(text);
    }
    opmlView.unmount();
  });
});

describe('ResourceCard 描述槽', () => {
  it('sourceError 优先占用描述槽并带 title', () => {
    const errored: ResourceSummary = {
      ...baseResource,
      sourceError: '来源解析失败：超时',
    };
    renderCard(errored);

    const desc = screen.getByText('来源解析失败：超时');
    expect(desc.className).toContain('text-warn');
    const slot = desc.closest('.sd-card-desc') as HTMLElement;
    expect(slot).not.toBeNull();
    expect(slot.getAttribute('title')).toBe('来源解析失败：超时');
    expect(screen.queryByText('演示用通用文件')).not.toBeInTheDocument();
  });
});

describe('ResourceCard TTS 需重新配置 provider', () => {
  const ttsResource = (enabled: boolean): ResourceSummary =>
    ({
      ...aiResource,
      id: 505,
      name: 'TTS 模型',
      enabled,
      ai: {
        ...aiResource.ai!,
        modelType: 'tts',
        model: 'tts-1',
        models: [
          {
            model: 'tts-1',
            mappings: ['tts-1'],
            enabled: true,
            type: 'tts',
            endpoints: [],
          },
        ],
        typeConfig: {},
      },
    }) as ResourceSummary;

  it('停用且需重配时显示 warn chip、禁用 Switch 并说明原因', async () => {
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(ttsResource(false), handlers);
    expect(screen.getByText('需重新配置 provider')).toBeInTheDocument();
    const toggle = screen.getByTestId('action-toggle-505');
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-label', '启用模型 TTS 模型（需先配置 TTS 上游供应商）');
    expect(toggle).toHaveAttribute('title', '需先配置 TTS 上游供应商，保存后再启用');
    await user.click(toggle);
    expect(handlers.onToggle).not.toHaveBeenCalled();
  });

  it('残留启用且需重配时允许关闭', async () => {
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(ttsResource(true), handlers);
    expect(screen.getByText('需重新配置 provider')).toBeInTheDocument();
    const toggle = screen.getByTestId('action-toggle-505');
    expect(toggle).not.toBeDisabled();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
  });
});
