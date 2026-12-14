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

  it('列表：名称/权限/固定掩码/时间/状态，已吊销无操作，已过期可吊销', async () => {
    apiMocks.accessTokens.mockResolvedValue(
      listResponse([
        item({ id: 1, name: '只读令牌' }),
        item({
          id: 2,
          name: '过期令牌',
          permission: 'readwrite',
          expiresAt: '2020-01-01T00:00:00.000Z',
        }),
        item({ id: 3, name: '吊销令牌', revokedAt: '2026-01-02T00:00:00.000Z', status: 'revoked' }),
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
    const expired = within(screen.getByTestId('access-token-row-2'));
    expect(expired.getByText('已过期')).toBeInTheDocument();
    expect(expired.getByText(/仍占名额/)).toBeInTheDocument();
    expect(expired.getByText('读写')).toBeInTheDocument();
    expect(expired.getByRole('button', { name: '吊销令牌「过期令牌」' })).toBeInTheDocument();
    const revoked = within(screen.getByTestId('access-token-row-3'));
    expect(revoked.getByText('已吊销')).toBeInTheDocument();
    expect(revoked.queryByRole('button')).toBeNull();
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
