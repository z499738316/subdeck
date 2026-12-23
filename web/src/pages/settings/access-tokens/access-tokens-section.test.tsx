import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import type { PatTokenView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { AccessTokensSection } from './access-tokens-section';

const apiMocks = vi.hoisted(() => ({
  accessTokens: vi.fn(),
  createAccessToken: vi.fn(),
  revokeAccessToken: vi.fn(),
  purgeAccessToken: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function item(overrides: Partial<PatTokenView> = {}): PatTokenView {
  return {
    id: 1,
    name: 'CI 部署',
    permission: 'readonly',
    mask: 'pat_****',
    status: 'active',
    createdAt: '2026-01-01T10:00:00.000Z',
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

function revokedItem(overrides: Partial<PatTokenView> = {}): PatTokenView {
  return item({
    revokedAt: '2026-01-02T00:00:00.000Z',
    status: 'revoked',
    ...overrides,
  });
}

function listResponse(items: PatTokenView[]) {
  return {
    data: items,
    meta: { max: 50, activeCount: items.filter((row) => !row.revokedAt).length },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.accessTokens.mockResolvedValue(listResponse([]));
  apiMocks.revokeAccessToken.mockResolvedValue(undefined);
  apiMocks.purgeAccessToken.mockResolvedValue(undefined);
});

describe('访问令牌面板：状态与列表', () => {
  it('空态显示用途与创建入口；加载态与错误重试可读', async () => {
    const user = userEvent.setup();
    apiMocks.accessTokens.mockRejectedValueOnce(new ApiError({ message: '网络错误', status: 0 }));
    const { unmount } = renderWithProviders(<AccessTokensSection />);
    expect(await screen.findByText('访问令牌读取失败')).toBeInTheDocument();
    apiMocks.accessTokens.mockResolvedValueOnce(listResponse([]));
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('没有访问令牌')).toBeInTheDocument();
    expect(screen.getByTestId('action-create-access-token')).toBeEnabled();
    unmount();
  });

  it('列表：名称/权限/固定掩码/时间/状态；仅已吊销行有「删除」，有效/过期行只有「吊销」', async () => {
    apiMocks.accessTokens.mockResolvedValue(
      listResponse([
        item({ id: 1, name: '只读令牌' }),
        item({
          id: 2,
          name: '过期令牌',
          permission: 'readwrite',
          expiresAt: '2020-01-01T00:00:00.000Z',
        }),
        revokedItem({ id: 3, name: '吊销令牌' }),
      ]),
    );
    renderWithProviders(<AccessTokensSection />);
    await screen.findByTestId('access-token-list');
    expect(screen.getByText('未吊销 2/50')).toBeInTheDocument();
    const active = within(screen.getByTestId('access-token-row-1'));
    expect(active.getByText('只读令牌')).toBeInTheDocument();
    expect(active.getByText('有效')).toBeInTheDocument();
    expect(active.getByText('只读')).toBeInTheDocument();
    expect(active.getByText('pat_****')).toBeInTheDocument();
    expect(active.getByText('从未使用')).toBeInTheDocument();
    expect(active.queryByRole('button', { name: /删除令牌/ })).toBeNull();
    const expired = within(screen.getByTestId('access-token-row-2'));
    expect(expired.getByText('已过期')).toBeInTheDocument();
    expect(expired.getByText(/仍占名额/)).toBeInTheDocument();
    expect(expired.getByText('读写')).toBeInTheDocument();
    expect(expired.getByRole('button', { name: '吊销令牌「过期令牌」' })).toBeInTheDocument();
    expect(expired.queryByRole('button', { name: /删除令牌/ })).toBeNull();
    const revoked = within(screen.getByTestId('access-token-row-3'));
    expect(revoked.getByText('已吊销')).toBeInTheDocument();
    const purge = revoked.getByRole('button', { name: '删除令牌「吊销令牌」' });
    expect(purge).toBeInTheDocument();
    expect(purge).toHaveClass('text-danger');
    expect(screen.queryByRole('button', { name: /显示|查看/ })).toBeNull();
  });

  it('达到 50 枚上限：创建禁用并显示上限提示', async () => {
    const items = Array.from({ length: 50 }, (_, index) =>
      item({ id: index + 1, name: `令牌 ${index + 1}` }),
    );
    apiMocks.accessTokens.mockResolvedValue(listResponse(items));
    renderWithProviders(<AccessTokensSection />);
    expect(await screen.findByText(/达到 50 枚上限/)).toBeInTheDocument();
    expect(screen.getByTestId('action-create-access-token')).toBeDisabled();
  });
});

describe('访问令牌面板：创建与吊销', () => {
  it('创建成功切到一次性明文弹窗；未复制关闭需二次确认', async () => {
    const user = userEvent.setup();
    const token = `pat_${'A'.repeat(48)}`;
    apiMocks.createAccessToken.mockResolvedValue({ data: { token, item: item({ name: 'CI' }) } });
    renderWithProviders(<AccessTokensSection />);
    await screen.findByTestId('action-create-access-token');
    await user.click(screen.getByTestId('action-create-access-token'));
    const createDialog = await screen.findByTestId('dialog-access-token-create');
    await user.type(within(createDialog).getByLabelText(/名称/), 'CI');
    await user.click(within(createDialog).getByRole('button', { name: '创建令牌' }));
    const secret = await screen.findByTestId('dialog-access-token-secret');
    expect(within(secret).getByLabelText('新访问令牌')).toHaveValue(token);
    expect(secret).toHaveTextContent('令牌只显示一次');
    expect(document.querySelector('input[data-private]')).toHaveValue(token);

    await user.click(within(secret).getByRole('button', { name: '完成' }));
    expect(await screen.findByRole('alertdialog')).toHaveAccessibleName('尚未复制令牌，确定关闭？');
    await user.click(screen.getByRole('button', { name: '仍然关闭' }));
    await waitFor(() =>
      expect(screen.queryByTestId('dialog-access-token-secret')).not.toBeInTheDocument(),
    );
    expect(document.querySelector('input[data-private]')).toBeNull();
    expect(document.body.innerHTML).not.toContain(token);
    expect(apiMocks.createAccessToken).toHaveBeenCalledWith({
      name: 'CI',
      permission: 'readonly',
      expiresInDays: null,
    });
  });

  it('吊销：二次确认展示名称与影响，成功后 toast 与列表刷新', async () => {
    const user = userEvent.setup();
    apiMocks.accessTokens.mockResolvedValue(listResponse([item({ id: 9, name: '要吊销' })]));
    renderWithProviders(<AccessTokensSection />);
    await user.click(await screen.findByRole('button', { name: '吊销令牌「要吊销」' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('令牌「要吊销」· 只读。');
    expect(dialog).toHaveTextContent('使用该令牌的脚本会立即收到 401；不可恢复。');
    await user.click(within(dialog).getByRole('button', { name: '吊销令牌' }));
    await waitFor(() => expect(apiMocks.revokeAccessToken).toHaveBeenCalledWith(9));
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('吊销成功'));
  });

  it('吊销失败保留行并显示错误；404 额外提示', async () => {
    const user = userEvent.setup();
    apiMocks.accessTokens.mockResolvedValue(listResponse([item({ id: 8, name: '失败令牌' })]));
    apiMocks.revokeAccessToken.mockRejectedValue(
      new ApiError({ message: '资源不存在', status: 404, code: 'not_found' }),
    );
    renderWithProviders(<AccessTokensSection />);
    await user.click(await screen.findByRole('button', { name: '吊销令牌「失败令牌」' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '吊销令牌' }));
    expect(await within(dialog).findByText(/令牌不存在，列表可能已更新/)).toBeInTheDocument();
    expect(screen.getByTestId('access-token-row-8')).toBeInTheDocument();
  });
});

describe('访问令牌面板：删除已吊销令牌', () => {
  it('删除：确认弹窗标题/说明含名称权限与不可恢复，确认按钮危险色，取消不改列表', async () => {
    const user = userEvent.setup();
    apiMocks.accessTokens.mockResolvedValue(
      listResponse([revokedItem({ id: 3, name: '取消目标' })]),
    );
    renderWithProviders(<AccessTokensSection />);
    await user.click(await screen.findByRole('button', { name: '删除令牌「取消目标」' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('删除访问令牌？');
    expect(dialog).toHaveTextContent('令牌「取消目标」· 只读。');
    expect(dialog).toHaveTextContent('记录将从列表永久移除，不可恢复；操作日志保留。');
    const confirm = within(dialog).getByRole('button', { name: '删除令牌' });
    expect(confirm).toHaveClass('bg-danger-strong');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(apiMocks.purgeAccessToken).not.toHaveBeenCalled();
    expect(screen.getByTestId('access-token-row-3')).toBeInTheDocument();
    expect(screen.getByText('未吊销 0/50')).toBeInTheDocument();
  });

  it('删除：请求中行按钮与确认按钮进入加载态，不可重复提交', async () => {
    const user = userEvent.setup();
    let resolvePurge: () => void = () => {};
    apiMocks.accessTokens.mockResolvedValue(listResponse([revokedItem({ id: 5, name: '待删除' })]));
    apiMocks.purgeAccessToken.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvePurge = resolve;
        }),
    );
    renderWithProviders(<AccessTokensSection />);
    const rowButton = await screen.findByRole('button', { name: '删除令牌「待删除」' });
    await user.click(rowButton);
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: '删除令牌' });
    await user.click(confirm);
    expect(within(dialog).getByRole('button', { name: '处理中…' })).toBeDisabled();
    expect(rowButton).toBeDisabled();
    expect(rowButton).toHaveAttribute('aria-busy', 'true');
    await user.click(within(dialog).getByRole('button', { name: '处理中…' }));
    resolvePurge();
    await waitFor(() => expect(apiMocks.purgeAccessToken).toHaveBeenCalledTimes(1));
  });
});

describe('访问令牌面板：删除成功、失败与空态焦点', () => {
  it('删除成功：弹窗关闭、提示删除成功、行消失并刷新列表', async () => {
    const user = userEvent.setup();
    apiMocks.accessTokens
      .mockResolvedValueOnce(
        listResponse([revokedItem({ id: 5, name: '旧令牌' }), item({ id: 6, name: '相邻令牌' })]),
      )
      .mockResolvedValue(listResponse([item({ id: 6, name: '相邻令牌' })]));
    apiMocks.purgeAccessToken.mockResolvedValue(undefined);
    renderWithProviders(<AccessTokensSection />);
    await user.click(await screen.findByRole('button', { name: '删除令牌「旧令牌」' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '删除令牌' }));
    await waitFor(() => expect(apiMocks.purgeAccessToken).toHaveBeenCalledWith(5));
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('删除成功'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await screen.findByTestId('access-token-row-6')).toBeInTheDocument();
    expect(screen.queryByTestId('access-token-row-5')).toBeNull();
    expect(screen.getByText('未吊销 1/50')).toBeInTheDocument();
    expect(apiMocks.accessTokens.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    [404, 'not_found', '令牌不存在，列表可能已更新'],
    [409, 'conflict', '仅吊销状态的令牌可删除'],
  ] as Array<[number, string, string]>)(
    '删除失败 %i：显示对应文案并刷新列表，弹窗保留可重试',
    async (status, code, text) => {
      const user = userEvent.setup();
      apiMocks.accessTokens.mockResolvedValue(listResponse([revokedItem({ id: 7, name: '失败' })]));
      apiMocks.purgeAccessToken.mockRejectedValue(new ApiError({ message: 'x', status, code }));
      renderWithProviders(<AccessTokensSection />);
      await user.click(await screen.findByRole('button', { name: '删除令牌「失败」' }));
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: '删除令牌' }));
      expect(await within(dialog).findByText(text)).toBeInTheDocument();
      expect(screen.getByTestId('access-token-row-7')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: '删除令牌' })).toBeEnabled();
    },
  );
});

describe('访问令牌面板：删除失败与删空后的焦点', () => {
  it('删除失败其他错误：通用文案，弹窗保留', async () => {
    const user = userEvent.setup();
    apiMocks.accessTokens.mockResolvedValue(
      listResponse([revokedItem({ id: 4, name: '网络失败' })]),
    );
    apiMocks.purgeAccessToken.mockRejectedValue(new ApiError({ message: '网络错误', status: 0 }));
    renderWithProviders(<AccessTokensSection />);
    await user.click(await screen.findByRole('button', { name: '删除令牌「网络失败」' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '删除令牌' }));
    expect(await within(dialog).findByText('网络错误')).toBeInTheDocument();
    expect(screen.getByTestId('access-token-row-4')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
  });

  it('删除最后一枚：显示空态，焦点落到「创建令牌」按钮', async () => {
    const user = userEvent.setup();
    apiMocks.accessTokens
      .mockResolvedValueOnce(listResponse([revokedItem({ id: 9, name: '最后令牌' })]))
      .mockResolvedValue(listResponse([]));
    apiMocks.purgeAccessToken.mockResolvedValue(undefined);
    renderWithProviders(<AccessTokensSection />);
    await user.click(await screen.findByRole('button', { name: '删除令牌「最后令牌」' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '删除令牌' }));
    expect(await screen.findByText('没有访问令牌')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('action-create-access-token')),
    );
  });
});

describe('删除请求通道：统一 request 自动附带 CSRF 头', () => {
  it('purgeAccessToken 以 POST 调 purge 端点，携带 x-csrf-token 与 same-origin', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const response = url.endsWith('/auth/me')
        ? new Response(JSON.stringify({ data: { csrfToken: 'csrf-purge' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(null, { status: 204 });
      calls.push({ url, init: init || {} });
      return response;
    }) as typeof fetch;
    try {
      const { accessTokensApi } = await import('@/lib/api/access-tokens');
      await accessTokensApi.purgeAccessToken(12);
    } finally {
      globalThis.fetch = originalFetch;
    }
    const purge = calls.find((call) => call.url.includes('/access-tokens/12/actions/purge'));
    expect(purge, '应发出 purge 请求').toBeTruthy();
    expect(purge?.init.method).toBe('POST');
    expect(purge?.init.credentials).toBe('same-origin');
    expect(new Headers(purge?.init.headers).get('x-csrf-token')).toBe('csrf-purge');
  });
});
