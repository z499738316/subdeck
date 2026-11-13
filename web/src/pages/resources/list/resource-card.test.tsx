import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { ResourceCard, type ResourceCardHandlers } from './resource-card';

vi.mock('@/lib/api', () => ({ api: { resources: vi.fn() } }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), dismissAll: vi.fn() },
}));

const READ_ERROR = '无法读取访问密钥；请重试或先轮换';

const baseResource = {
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
  publicPath: '/raw/demo-deck.txt',
  stats: {},
} as unknown as Resource;

const aiResource = {
  ...baseResource,
  id: 202,
  slug: 'demo-ai',
  name: 'AI 模型 A',
  kind: 'ai_model',
  publicPath: '',
  ai: {
    protocol: 'anthropic',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      { type: 'openai-response', path: '/v1/responses', method: 'POST' },
      { type: 'openai-response-compact', path: '/v1/responses/compact', method: 'POST' },
      { type: 'demo-long-endpoint', path: '/v1/demo', method: 'POST' },
    ],
    baseUrl: 'https://api.example.com',
    model: 'demo-model',
    modelType: 'chat',
    capabilities: ['text', 'vision'],
    typeConfig: {},
    limits: {},
    auth: 'none',
    allowPrivate: true,
    thinkingPolicy: '',
    hasKey: false,
    budget: {},
    keyStrategy: '',
    pricing: {},
  },
} as unknown as Resource;

const sourceResource = {
  ...baseResource,
  id: 303,
  slug: 'demo-source',
  name: '来源资源 B',
  sourceUrl: 'https://upstream.example/demo.txt',
  sourceAutoUpdate: true,
} as unknown as Resource;

function makeHandlers(): ResourceCardHandlers {
  return {
    onToggle: vi.fn(),
    onDuplicate: vi.fn(),
    onSync: vi.fn(),
    onDelete: vi.fn(),
    onAvailability: vi.fn(),
    onAccess: vi.fn(),
  };
}

function renderCard(
  resource: Resource = baseResource,
  handlers: ResourceCardHandlers = makeHandlers(),
) {
  const view = render(
    <MemoryRouter>
      <ResourceCard resource={resource} baseUrl="https://example.com" handlers={handlers} />
    </MemoryRouter>,
  );
  return { ...view, handlers };
}

afterEach(() => {
  secretVault.clear();
  vi.mocked(api.resources).mockReset();
  vi.mocked(copyText).mockReset();
});

describe('ResourceCard 受保护复制', () => {
  it('vault 为空时先 refetch 列表；仍无 token 才复制公开链接', async () => {
    vi.mocked(api.resources).mockResolvedValue({ items: [] } as never);
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderCard();

    const button = screen.getByRole('button', { name: '复制公开链接：资源 A' });
    expect(button.className).toContain('h-[28px]');
    expect(button.className).toContain('w-[28px]');
    expect(button.className).toContain('max-lg:h-[var(--tap-min)]');
    expect(button.className).toContain('max-lg:w-[var(--tap-min)]');
    expect(button.className).not.toContain('h-[32px]');
    await user.click(button);

    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(api.resources).toHaveBeenCalledTimes(1);
    expect(vi.mocked(copyText).mock.calls[0][0]).toBe('https://example.com/raw/demo-deck.txt');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('ResourceCard 受保护复制确认', () => {
  it('refetch 找到 token 时二次确认，写入受保护 URL 且 DOM 不含明文', async () => {
    const token = 'fetched-resource-token';
    vi.mocked(api.resources).mockImplementation(async () => {
      secretVault.set(resourceSecretKey(baseResource.id), token);
      return { items: [] } as never;
    });
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    const { container } = renderCard();

    await user.click(screen.getByRole('button', { name: '复制公开链接：资源 A' }));
    const dialog = await screen.findByRole('alertdialog', { name: '复制受保护的链接？' });
    expect(dialog.textContent).toContain('链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。');
    expect(container.innerHTML).not.toContain(token);

    await user.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0][0]).toBe(
      `https://example.com/raw/demo-deck.txt?token=${token}`,
    );
    expect(container.innerHTML).not.toContain(token);
  });

  it('vault 已有 token 时直接确认，不再发起 refetch', async () => {
    secretVault.set(resourceSecretKey(baseResource.id), 'vault-token');
    vi.mocked(api.resources).mockResolvedValue({ items: [] } as never);
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    const { container } = renderCard();

    await user.click(screen.getByRole('button', { name: '复制受保护链接：资源 A' }));
    expect(await screen.findByRole('alertdialog', { name: '复制受保护的链接？' })).toBeVisible();
    expect(api.resources).not.toHaveBeenCalled();
    expect(container.innerHTML).not.toContain('vault-token');

    await user.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0][0]).toBe(
      'https://example.com/raw/demo-deck.txt?token=vault-token',
    );
  });
});

describe('ResourceCard 复制失败降级', () => {
  it('按钮保持可点，原因只进 title 与 sr-only，再点一次会重新 refetch', async () => {
    vi.mocked(api.resources).mockRejectedValue(new Error('network down'));
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    const { container } = renderCard();

    const button = screen.getByRole('button', { name: '复制公开链接：资源 A' });
    await user.click(button);

    await waitFor(() => expect(button).not.toBeDisabled());
    expect(api.resources).toHaveBeenCalledTimes(1);
    expect(button.getAttribute('title')).toContain(READ_ERROR);
    const describedBy = button.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const reason = document.getElementById(describedBy as string);
    expect(reason).not.toBeNull();
    expect(reason?.className).toContain('sr-only');
    expect(reason?.textContent).toContain(READ_ERROR);
    expect(reason?.textContent).toContain('点击可重试');
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(copyText).not.toHaveBeenCalled();
    // 原因只存在于 sr-only 元素中，卡片正文没有可见失败文案或警告行。
    expect(screen.getAllByText(READ_ERROR, { exact: false })).toHaveLength(1);
    expect(container.querySelector('.text-warn')).toBeNull();

    await user.click(button);
    await waitFor(() => expect(api.resources).toHaveBeenCalledTimes(2));
    expect(copyText).not.toHaveBeenCalled();
    await waitFor(() => expect(button).not.toBeDisabled());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('ResourceCard 统一卡外框与槽位', () => {
  it('使用 CardShell 固定外框：article / sd-card / 无旧高度类 / 标题非链接', () => {
    renderCard();
    const card = screen.getByTestId('card-raw-101');
    expect(card.tagName).toBe('ARTICLE');
    expect(card.getAttribute('aria-label')).toBe('资源 A 资源');
    for (const expected of [
      'sd-card',
      'sd-card-paper',
      'rounded-lg',
      'border-border-soft',
      'bg-surface',
      'shadow-panel',
    ]) {
      expect(card.className, expected).toContain(expected);
    }
    expect(card.className).not.toContain('min-h-[180px]');
    expect(card.className).not.toContain('md:min-h-[200px]');
    expect(card.className).not.toContain('p-3');
    expect(card.className).not.toContain('gap-1.5');

    const title = screen.getByRole('heading', { level: 2, name: '资源 A' });
    expect(title.className).toContain('truncate');
    expect(title.getAttribute('title')).toBe('资源 A');
    expect(title.querySelector('a')).toBeNull();

    const path = screen.getByTitle('/raw/demo-deck.txt');
    expect(path.tagName).toBe('P');
    expect(path.className).toContain('truncate');
    expect(path.className).toContain('font-mono');
    expect(path.textContent).toBe('/raw/demo-deck.txt');

    const desc = screen.getByText('演示用通用文件');
    expect(desc.className).toContain('sd-card-desc');

    const meta = card.querySelector('.sd-card-meta') as HTMLElement;
    expect(meta).not.toBeNull();
    expect(meta.className).toContain('sd-card-meta');
    expect(meta.textContent).toContain('已发布');
    expect(meta.textContent).toContain('0 行');
  });
});

describe('ResourceCard 头部与操作区', () => {
  it('开关在头部右侧，顶部徽标不超过 3 个', async () => {
    secretVault.set(resourceSecretKey(aiResource.id), 'vault-token');
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(aiResource, handlers);

    const card = screen.getByTestId('card-ai_model-202');
    const head = card.firstElementChild as HTMLElement;
    expect(head.className).toContain('h-10');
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
    expect(leftSlot.textContent).toContain('受保护');
    expect(leftSlot.textContent).toContain('未配置密钥');

    await user.click(toggle);
    expect(handlers.onToggle).toHaveBeenCalledWith(aiResource);
  });

  it('操作区左内容、右删除与编辑，编辑最右且在窄屏只显示图标', () => {
    renderCard();
    const actions = screen.getByTestId('card-actions-101');
    const left = actions.querySelector('.sd-card-actions-left') as HTMLElement;
    const right = actions.querySelector('.sd-card-actions-right') as HTMLElement;
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left.contains(screen.getByTestId('action-copy-link-101'))).toBe(true);
    expect(left.contains(screen.getByTestId('action-more-resource-101'))).toBe(true);
    expect(left.querySelector('[data-testid="action-access-101"]')).toBeNull();
    expect(left.querySelector('[data-testid="action-availability-101"]')).toBeNull();

    const deleteButton = screen.getByTestId('action-delete-101');
    const edit = screen.getByTestId('action-edit-resource-101');
    expect(right.children).toHaveLength(2);
    expect(right.firstElementChild).toBe(deleteButton);
    expect(right.lastElementChild).toBe(edit);
    expect(edit.getAttribute('href')).toBe('/r/101');
    expect(edit.getAttribute('aria-label')).toBe('编辑资源 资源 A');
    expect(edit.textContent).toBe('编辑');
    const editText = edit.querySelector('span') as HTMLElement;
    expect(editText.className).toContain('max-lg:sr-only');
    expect(edit.className).toContain('max-lg:w-10');
    expect(edit.className).toContain('max-lg:h-10');
    expect(edit.className).toContain('max-lg:justify-center');
  });
});

describe('ResourceCard 触控目标', () => {
  it('顶部开关提供 40×40 命中区，轨道视觉尺寸保持 36×20', () => {
    renderCard();
    const toggle = screen.getByTestId('action-toggle-101');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle.className).toContain('size-[var(--tap-min)]');
    const track = toggle.firstElementChild as HTMLElement;
    expect(track.className).toContain('h-[20px]');
    expect(track.className).toContain('w-[36px]');
  });

  it('启停 pending 时 Switch 禁用并标记 aria-busy，命中区仍为 40', () => {
    renderCard(baseResource, { ...makeHandlers(), togglingId: 101 });
    const toggle = screen.getByTestId('action-toggle-101');
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-busy', 'true');
    expect(toggle.className).toContain('size-[var(--tap-min)]');
    const track = toggle.firstElementChild as HTMLElement;
    expect(track.className).toContain('h-[20px]');
    expect(track.className).toContain('w-[36px]');
  });
});

describe('ResourceCard 类型操作', () => {
  it('AI 卡提供可用性与接入，raw 卡只有复制与更多', () => {
    renderCard(aiResource);
    const actions = screen.getByTestId('card-actions-202');
    const left = actions.querySelector('.sd-card-actions-left') as HTMLElement;
    expect(left.querySelector('[data-testid="action-availability-202"]')).not.toBeNull();
    expect(left.querySelector('[data-testid="action-access-202"]')).not.toBeNull();
    expect(screen.getByTestId('action-availability-202').getAttribute('aria-label')).toBe(
      '查看可用性 AI 模型 A',
    );
    expect(screen.getByTestId('action-access-202').getAttribute('aria-label')).toBe(
      '接入资源 AI 模型 A',
    );
  });

  it('复制/删除/编辑/开关/更多的可访问名都包含对象名', () => {
    renderCard();
    expect(screen.getByTestId('action-copy-link-101').getAttribute('aria-label')).toBe(
      '复制公开链接：资源 A',
    );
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

  it('有来源时追加从来源更新，点击调用 onSync', async () => {
    const handlers = makeHandlers();
    const user = userEvent.setup();
    renderCard(sourceResource, handlers);

    await user.click(screen.getByTestId('action-more-resource-303'));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent?.trim())).toEqual(['创建副本', '从来源更新']);
    await user.click(screen.getByRole('menuitem', { name: /从来源更新/ }));
    expect(handlers.onSync).toHaveBeenCalledWith(sourceResource);
  });
});

describe('ResourceCard 元信息', () => {
  it('长端点并入单行元信息，不再有旧徽标 testid', () => {
    renderCard(aiResource);
    expect(screen.queryByTestId('endpoint-badge-202')).not.toBeInTheDocument();
    const meta = screen
      .getByTestId('card-ai_model-202')
      .querySelector('.sd-card-meta') as HTMLElement;
    expect(meta.textContent).toContain(
      'Anthropic / Chat / Responses / Responses Compact / demo-long-endpoint',
    );
    expect(meta.textContent).toContain('demo-model');
    expect(meta.textContent).toContain('对话');
    expect(meta.textContent).toContain('能力 文本、视觉');
  });
});

describe('ResourceCard 描述槽', () => {
  it('sourceError 优先占用描述槽并带 title', () => {
    const errored = {
      ...baseResource,
      sourceError: '来源解析失败：超时',
    } as unknown as Resource;
    renderCard(errored);

    const desc = screen.getByText('来源解析失败：超时');
    expect(desc.className).toContain('text-warn');
    const slot = desc.closest('.sd-card-desc') as HTMLElement;
    expect(slot).not.toBeNull();
    expect(slot.getAttribute('title')).toBe('来源解析失败：超时');
    expect(screen.queryByText('演示用通用文件')).not.toBeInTheDocument();
  });
});
