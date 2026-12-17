import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpAggregation } from '@/components/mcp/types';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { renderWithProviders } from '@/test/utils';
import { AggregationCard, type AggregationCallbacks } from './aggregation-card';

vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), dismissAll: vi.fn() },
}));

const PUBLIC_URL = 'https://deck.example.com/mcp/g/demo';
const LAST_CHECK_AT = '2026-11-10T10:00:00.000Z';
const MEMBERS_LINE = '成员 2/3 · 工具 5 · Token 2/4';

function aggregation(partial: Partial<McpAggregation> = {}): McpAggregation {
  return {
    id: 21,
    name: '聚合 A',
    slug: 'demo-deck',
    description: '演示聚合说明',
    enabled: true,
    expiresAt: null,
    path: '/mcp/g/demo',
    directPath: '/mcp/g/demo',
    url: PUBLIC_URL,
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    serverCount: 3,
    enabledServerCount: 2,
    toolCount: 5,
    health: { status: 'on', lastCheckAt: LAST_CHECK_AT, lastError: '', toolCount: 5 },
    tokenCount: 4,
    activeTokenCount: 2,
    expiredTokenCount: 1,
    revokedTokenCount: 1,
    members: [],
    revision: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  };
}

function callbacks(overrides: Partial<AggregationCallbacks> = {}): AggregationCallbacks {
  return {
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onCheck: vi.fn(),
    onToggleEnabled: vi.fn(),
    onVersions: vi.fn(),
    ...overrides,
  };
}

interface RenderCardOptions {
  aggregation?: McpAggregation;
  checking?: boolean;
  updating?: boolean;
  now?: number;
  callbacks?: AggregationCallbacks;
}

function renderCard(options: RenderCardOptions = {}) {
  const handlers = options.callbacks ?? callbacks();
  const view = renderWithProviders(
    <AggregationCard
      aggregation={options.aggregation ?? aggregation()}
      checking={options.checking ?? false}
      updating={options.updating ?? false}
      now={options.now}
      callbacks={handlers}
    />,
  );
  return { ...view, callbacks: handlers };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
});

describe('AggregationCard 内容槽', () => {
  it('renders name, public url, member/tool/token summary, status and last check', () => {
    renderCard();
    const card = screen.getByTestId('card-mcp-21');
    expect(card).toHaveAttribute('data-kind', 'mcp');
    expect(card).toHaveAttribute('aria-label', '聚合 A MCP 聚合');

    expect(within(card).getByText('MCP 聚合')).toBeInTheDocument();
    expect(within(card).getByRole('heading', { name: '聚合 A' })).toHaveAttribute(
      'title',
      '聚合 A',
    );
    expect(within(card).getByText(PUBLIC_URL)).toHaveAttribute('title', PUBLIC_URL);
    expect(within(card).getByText(MEMBERS_LINE)).toBeInTheDocument();
    const description = within(card).getByText('演示聚合说明');
    expect(description).toHaveClass('block', 'truncate');
    expect(within(card).getByText('可用')).toBeInTheDocument();
    expect(within(card).getByText(/^最近检查 /)).toBeInTheDocument();
    expect(within(card).getByRole('switch', { name: '停用 MCP 聚合 聚合 A' })).toHaveAttribute(
      'data-testid',
      'action-toggle-21',
    );
    expect(within(card).getByRole('switch')).toBeChecked();

    // Token/成员/工具明细只在详情页出现。
    expect(within(card).queryByRole('button', { name: /Token 管理/ })).not.toBeInTheDocument();
    expect(within(card).queryByText(/工具前缀/)).not.toBeInTheDocument();
    expect(card.querySelector('[data-testid^="mcp-member-row-"]')).toBeNull();
  });

  it('falls back to the path when the public url is not configured', () => {
    renderCard({ aggregation: aggregation({ url: '' }) });
    const path = screen.getByText('/mcp/g/demo');
    expect(path).toHaveAttribute('title', '/mcp/g/demo');
  });

  it('shows a placeholder instead of a bare dash when no public address exists', () => {
    renderCard({ aggregation: aggregation({ url: '', path: '' }) });
    const placeholder = screen.getByText('暂无公开路径');
    expect(placeholder).toHaveAttribute('title', '暂无公开路径');
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('shows the disabled state when the aggregation is turned off', () => {
    renderCard({ aggregation: aggregation({ enabled: false }) });
    expect(screen.getByText(/停用$/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '启用 MCP 聚合 聚合 A' })).not.toBeChecked();
  });
});

describe('AggregationCard warning 归一化', () => {
  it('never renders an object warning inside the card', () => {
    renderCard({
      aggregation: aggregation({
        warning: {
          code: 'public_url_unavailable',
          message: '无法生成绝对地址，请使用相对路径或配置对外地址',
        },
      }),
    });
    const card = screen.getByTestId('card-mcp-21');
    expect(card.textContent).not.toContain('[object Object]');
    expect(card.textContent).not.toContain('无法生成绝对地址');
    expect(within(card).getByText('演示聚合说明')).toBeInTheDocument();
  });

  it('uses only health.lastError as the card error line', () => {
    renderCard({
      aggregation: aggregation({
        warning: { code: 'public_url_unavailable', message: '页面级警告' },
        health: { status: 'bad', lastCheckAt: LAST_CHECK_AT, lastError: '上游 501', toolCount: 0 },
      }),
    });
    const card = screen.getByTestId('card-mcp-21');
    expect(within(card).getByText('上游 501')).toHaveClass('text-danger');
    expect(card.textContent).not.toContain('页面级警告');
    expect(card.textContent).not.toContain('[object Object]');
  });
});

describe('AggregationCard 操作区', () => {
  it('renders the seven actions directly with the shared frame testids', () => {
    renderCard();
    const card = screen.getByTestId('card-mcp-21');
    const actions = within(card).getByTestId('card-actions-21');

    const copy = within(actions).getByTestId('action-copy-21');
    expect(copy).toBeEnabled();
    expect(copy).toHaveAttribute('aria-label', '复制聚合地址：聚合 A');
    expect(copy).toHaveAttribute('title', '复制聚合地址');
    expect(copy).not.toHaveAttribute('aria-describedby');

    const check = within(actions).getByTestId('action-check-21');
    expect(check).toHaveAttribute('aria-label', '检查 MCP 聚合 聚合 A');
    expect(check).toHaveAttribute('title', '检查');

    const manage = within(actions).getByTestId('action-manage-21');
    expect(manage.tagName).toBe('A');
    expect(manage).toHaveAttribute('href', '/aggregates/mcp/21');
    expect(manage).toHaveAttribute('aria-label', '管理 MCP 聚合 聚合 A');

    const versions = within(actions).getByTestId('action-versions-21');
    expect(versions).toHaveAccessibleName('版本历史 聚合 A');
    expect(versions).toHaveAttribute('title', '版本历史');
    const left = actions.querySelector('.sd-card-actions-left');
    expect(
      [...left!.querySelectorAll('[data-testid]')].map((node) => node.getAttribute('data-testid')),
    ).toEqual(['action-copy-21', 'action-check-21', 'action-manage-21', 'action-versions-21']);

    const remove = within(actions).getByTestId('action-delete-21');
    expect(remove).toHaveAttribute('aria-label', '删除 MCP 聚合 聚合 A');
    expect(remove).toHaveAttribute('title', '删除 MCP 聚合 聚合 A');

    const edit = within(actions).getByTestId('action-edit-21');
    expect(edit).toHaveTextContent('编辑');
    expect(edit).toHaveAttribute('title', '编辑 MCP 聚合 聚合 A');

    const right = actions.querySelector('.sd-card-actions-right');
    expect(right).not.toBeNull();
    expect(right?.lastElementChild).toBe(edit);
    expect(right?.firstElementChild).toBe(remove);
  });
});

describe('AggregationCard 操作区状态', () => {
  it('disables copy with a silent described reason when the public url is missing', () => {
    renderCard({ aggregation: aggregation({ url: '' }) });
    const copy = screen.getByTestId('action-copy-21');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('title', '对外地址未配置');
    expect(copy).toHaveAttribute('aria-describedby', 'mcp-url-reason-21');
    const reason = screen.getByText('对外地址未配置，无法复制');
    expect(reason).toHaveAttribute('id', 'mcp-url-reason-21');
    expect(reason).toHaveClass('sr-only');
  });

  it('keeps the check button geometry while it is loading', () => {
    const { rerender } = renderCard();
    const before = screen.getByTestId('action-check-21');
    const beforeClass = before.className;
    expect(before).toBeEnabled();
    expect(before).toHaveAttribute('aria-label', '检查 MCP 聚合 聚合 A');

    rerender(
      <AggregationCard
        aggregation={aggregation()}
        checking
        updating={false}
        callbacks={callbacks()}
      />,
    );

    const after = screen.getByTestId('action-check-21');
    expect(after).toBeDisabled();
    expect(after).toHaveAttribute('aria-busy', 'true');
    expect(after).toHaveAttribute('aria-label', '检查 MCP 聚合 聚合 A');
    expect(after.className).toBe(beforeClass);
    expect(after.querySelector('.animate-spin')).not.toBeNull();
    expect(after.closest('.sd-card-actions-left')).not.toBeNull();
  });

  it('disables the toggle while an update is pending but keeps its accessible name', () => {
    renderCard({ updating: true });
    const toggle = screen.getByTestId('action-toggle-21');
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleName('停用 MCP 聚合 聚合 A');
  });
});

describe('AggregationCard 回调', () => {
  it('forwards check, delete and edit with the aggregation object', async () => {
    const user = userEvent.setup();
    const handlers = callbacks();
    renderCard({ callbacks: handlers });

    await user.click(screen.getByTestId('action-check-21'));
    expect(handlers.onCheck).toHaveBeenCalledTimes(1);
    expect(handlers.onCheck).toHaveBeenCalledWith(expect.objectContaining({ id: 21 }));

    await user.click(screen.getByTestId('action-delete-21'));
    expect(handlers.onDelete).toHaveBeenCalledTimes(1);
    expect(handlers.onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 21 }));

    await user.click(screen.getByTestId('action-edit-21'));
    expect(handlers.onEdit).toHaveBeenCalledTimes(1);
    expect(handlers.onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 21 }));

    await user.click(screen.getByTestId('action-versions-21'));
    expect(handlers.onVersions).toHaveBeenCalledTimes(1);
    expect(handlers.onVersions).toHaveBeenCalledWith(expect.objectContaining({ id: 21 }));
  });

  it('reports the next enabled state and copies the public url', async () => {
    const user = userEvent.setup();
    const handlers = callbacks();
    renderCard({ callbacks: handlers });

    await user.click(screen.getByTestId('action-toggle-21'));
    expect(handlers.onToggleEnabled).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ id: 21 }),
      false,
    );

    await user.click(screen.getByTestId('action-copy-21'));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(PUBLIC_URL));
    expect(toast.success).toHaveBeenCalledWith('已复制');
  });
});

describe('AggregationCard 说明与错误槽', () => {
  it('truncates a long description to one line and keeps the full text in title', () => {
    const longDescription = '说明'.repeat(120);
    renderCard({ aggregation: aggregation({ description: longDescription }) });

    const line = screen.getByText(longDescription);
    expect(line).toHaveClass('block', 'truncate');
    const slot = line.parentElement;
    expect(slot).not.toBeNull();
    expect(slot?.getAttribute('title')).toBe(`${MEMBERS_LINE}\n${longDescription}`);
    expect(slot?.className).toContain('overflow-hidden');
  });

  it('uses the health error in the description slot with danger tone and 200-char cutoff', () => {
    const longError = `上游不可达：${'E'.repeat(300)}`;
    const trimmed = `${longError.slice(0, 200)}…`;
    renderCard({
      aggregation: aggregation({
        description: '',
        health: { status: 'bad', lastCheckAt: LAST_CHECK_AT, lastError: longError, toolCount: 0 },
      }),
    });

    const line = screen.getByText(trimmed);
    expect(line).toHaveClass('block', 'truncate', 'text-danger');
    expect(line.parentElement?.getAttribute('title')).toBe(`${MEMBERS_LINE}\n${trimmed}`);
    expect(screen.getByText('异常')).toBeInTheDocument();
  });
});

describe('AggregationCard 到期徽标（AC-02 / AC-07）', () => {
  const NOW = Date.parse('2026-11-30T10:00:00.000Z');
  const DAY = 86_400_000;

  it('启用且未到期：MCP 徽标第一，到期倒计时第二', () => {
    renderCard({
      now: NOW,
      aggregation: aggregation({
        expiresAt: new Date(NOW + 30 * DAY - 1000).toISOString(),
      }),
    });
    const head = screen.getByTestId('card-mcp-21').querySelector('[data-slot="head"]')!;
    const left = head.firstElementChild as HTMLElement;
    expect(left.children[0].textContent).toBe('MCP 聚合');
    expect(left.children[1].textContent).toBe('30 天后到期');
    expect(head.textContent).toContain('30 天后到期');
    expect(screen.getByTestId('card-expiry-21').getAttribute('aria-live')).toBe('off');
    expect(screen.getByTestId('card-expiry-21').getAttribute('title')).toContain('到期时间：');
    expect(within(screen.getByTestId('card-mcp-21')).getByRole('switch')).toBeChecked();
  });

  it('已到期：到期停止、开关按关渲染、状态 chip 停用，健康检查文案保留', () => {
    renderCard({
      now: NOW,
      aggregation: aggregation({ expiresAt: new Date(NOW - 1000).toISOString() }),
    });
    const card = screen.getByTestId('card-mcp-21');
    expect(within(card).getByTestId('card-expiry-21').textContent).toBe('到期停止');
    const toggle = within(card).getByRole('switch');
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleName('启用 MCP 聚合 聚合 A');
    expect(within(card).getByText('停用')).toBeInTheDocument();
    expect(within(card).getByText(/^最近检查 /)).toBeInTheDocument();
  });

  it('停用且未到期 / 永久：不显示到期徽标', () => {
    const disabled = renderCard({
      now: NOW,
      aggregation: aggregation({ enabled: false, expiresAt: new Date(NOW + DAY).toISOString() }),
    });
    expect(screen.queryByTestId('card-expiry-21')).toBeNull();
    disabled.unmount();
    renderCard({ now: NOW });
    expect(screen.queryByTestId('card-expiry-21')).toBeNull();
  });
});

describe('AggregationCard 统一外框', () => {
  it('uses the shared card frame classes without legacy min-height utilities', () => {
    renderCard();
    const card = screen.getByTestId('card-mcp-21');
    expect(card.tagName).toBe('ARTICLE');
    expect(card).toHaveClass('sd-card', 'sd-card-paper', '@container');
    expect(card.className).not.toContain('min-h-[180px]');
    expect(card.className).not.toContain('min-h-[200px]');
    expect(card.className).not.toContain('compact');
    expect(screen.getByTestId('card-actions-21')).toHaveClass('sd-card-actions');
  });

  it('renders the six slots in the unified order', () => {
    renderCard();
    const card = screen.getByTestId('card-mcp-21');
    expect(
      Array.from(card.children)
        .filter((node) => node.hasAttribute('data-slot'))
        .map((node) => node.getAttribute('data-slot')),
    ).toEqual(['head', 'identity', 'desc', 'facts', 'meta', 'actions']);
    expect(within(card).getByTestId('icon-pod-mcp')).toHaveClass('size-10');
  });
});

describe('AggregationCard 相对地址复制', () => {
  it('disables copy for a relative url when the public address is unavailable', async () => {
    const user = userEvent.setup();
    renderCard({
      aggregation: aggregation({
        url: '/mcp/g/demo',
        urlSource: 'relative',
        publicUrlAvailable: false,
      }),
    });
    const copy = screen.getByTestId('action-copy-21');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('title', '对外地址未配置');
    expect(copy).toHaveAttribute('aria-describedby', 'mcp-url-reason-21');
    expect(screen.getByText('/mcp/g/demo')).toHaveAttribute('title', '/mcp/g/demo');
    expect(screen.getByText('对外地址未配置，无法复制')).toHaveClass('sr-only');

    await user.click(copy);
    expect(copyText).not.toHaveBeenCalled();
  });
});
