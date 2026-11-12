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

const resource: Resource = {
  id: 101,
  slug: 'demo',
  name: '演示配置',
  kind: 'raw',
  ruleType: '',
  description: '测试用通用文件',
  sourceUrl: '',
  sourceAutoUpdate: false,
  sourceError: '',
  ai: null,
  tvbox: null,
  enabled: true,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  publicPath: '/raw/demo.txt',
  stats: {},
} as unknown as Resource;

const handlers: ResourceCardHandlers = {
  onToggle: vi.fn(),
  onDuplicate: vi.fn(),
  onSync: vi.fn(),
  onDelete: vi.fn(),
  onAvailability: vi.fn(),
  onAccess: vi.fn(),
};

const AI_ENDPOINT_LABEL =
  'Anthropic / Chat / Responses / Responses Compact / r4-long-endpoint-gateway-primary';
const aiResource = {
  ...resource,
  id: 202,
  slug: 'r4-long-endpoint-ai',
  name: '长端点 AI 模型',
  kind: 'ai_model',
  publicPath: '',
  ai: {
    protocol: 'anthropic',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      { type: 'openai-response', path: '/v1/responses', method: 'POST' },
      { type: 'openai-response-compact', path: '/v1/responses/compact', method: 'POST' },
      { type: 'r4-long-endpoint-gateway-primary', path: '/v1/chat/completions', method: 'POST' },
    ],
    baseUrl: 'https://api.example.com/v1',
    model: 'r4-long-endpoint-model',
    modelType: 'chat',
    capabilities: [],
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

function renderCard() {
  return render(
    <MemoryRouter>
      <ResourceCard resource={resource} baseUrl="https://example.com" handlers={handlers} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  secretVault.clear();
  vi.mocked(api.resources).mockReset();
  vi.mocked(copyText).mockReset();
});

describe('ResourceCard 受保护复制', () => {
  it('vault 为空时先 refetch 列表；成功仍无 token 才复制公开链接', async () => {
    vi.mocked(api.resources).mockResolvedValue({ resources: [] } as never);
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderCard();

    const button = screen.getByRole('button', { name: '复制公开链接：演示配置' });
    expect(button.className).toContain('h-[40px]');
    expect(button.className).toContain('w-[40px]');
    await user.click(button);

    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(api.resources).toHaveBeenCalledTimes(1);
    expect(vi.mocked(copyText).mock.calls[0][0]).toBe('https://example.com/raw/demo.txt');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('refetch 找到 token 时二次确认，剪贴板写入受保护 URL 且 DOM 不含明文', async () => {
    const token = 'fetched-resource-token';
    vi.mocked(api.resources).mockImplementation(async () => {
      secretVault.set(resourceSecretKey(resource.id), token);
      return { resources: [] } as never;
    });
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    const { container } = renderCard();

    await user.click(screen.getByRole('button', { name: '复制公开链接：演示配置' }));
    const dialog = await screen.findByRole('alertdialog', { name: '复制受保护的链接？' });
    expect(dialog.textContent).toContain('链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。');
    expect(container.innerHTML).not.toContain(token);

    await user.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0][0]).toBe(
      `https://example.com/raw/demo.txt?token=${token}`,
    );
  });
});

describe('ResourceCard AI endpoint 徽标', () => {
  for (const compact of [true, false]) {
    it(`${compact ? 'compact' : '标准'}卡：长端点徽标限宽截断，title 保留完整文案`, () => {
      render(
        <MemoryRouter>
          <ResourceCard
            resource={aiResource}
            baseUrl="https://example.com"
            handlers={handlers}
            compact={compact}
          />
        </MemoryRouter>,
      );

      const badge = screen.getByTestId('endpoint-badge-202');
      expect(badge.getAttribute('title')).toBe(AI_ENDPOINT_LABEL);
      expect(badge.textContent).toBe(AI_ENDPOINT_LABEL);
      expect(badge.className).toContain('max-w-full');
      expect(badge.className).toContain('min-w-0');
      expect(badge.className).not.toContain('shrink-0');
      expect(badge.firstElementChild?.className).toContain('truncate');
    });
  }
});

describe('ResourceCard 复制降级与失败', () => {
  it('refetch 失败时阻止复制并显示原因与重试', async () => {
    vi.mocked(api.resources).mockRejectedValue(new Error('network down'));
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderCard();

    const button = screen.getByRole('button', { name: '复制公开链接：演示配置' });
    await user.click(button);

    const reason = await screen.findByText('无法读取访问密钥；请重试或先轮换');
    expect(button).toBeDisabled();
    expect(button.getAttribute('aria-describedby')).toBe(reason.id);
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(copyText).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('vault 已有 token 时直接确认，不再发起 refetch', async () => {
    secretVault.set(resourceSecretKey(resource.id), 'vault-token');
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderCard();

    await user.click(screen.getByRole('button', { name: '复制受保护链接：演示配置' }));
    expect(await screen.findByRole('alertdialog', { name: '复制受保护的链接？' })).toBeVisible();
    expect(api.resources).not.toHaveBeenCalled();
  });
});
