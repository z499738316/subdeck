import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { AccessTokenSecretDialog } from './access-token-secret-dialog';

const copyMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/copy', () => ({ copyText: copyMock }));

const TOKEN = `pat_${'B'.repeat(48)}`;
const secret = { token: TOKEN, name: 'CI', permission: 'readonly' as const };

beforeEach(() => {
  vi.clearAllMocks();
  copyMock.mockResolvedValue({ ok: true });
});

describe('一次性明文弹窗', () => {
  it('复制成功用「复制成功」并走 sensitive，已复制关闭不弹确认', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithProviders(<AccessTokenSecretDialog secret={secret} onClose={onClose} />);
    expect(screen.getByLabelText('新访问令牌')).toHaveValue(TOKEN);
    expect(
      screen.getByText('令牌只显示一次。关闭后无法再次查看，请立即复制。'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '复制令牌' }));
    expect(copyMock).toHaveBeenCalledWith(TOKEN, { sensitive: true });
    expect(await screen.findByRole('button', { name: '复制成功' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '完成' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('未复制关闭需确认；取消不关闭，确认才清除', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithProviders(<AccessTokenSecretDialog secret={secret} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: '完成' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveAccessibleName('尚未复制令牌，确定关闭？');
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '完成' }));
    await user.click(await screen.findByRole('button', { name: '仍然关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('复制失败显示可读原因，明文仍可手动选择', async () => {
    const user = userEvent.setup();
    copyMock.mockResolvedValue({ ok: false, reason: '复制失败，请检查浏览器剪贴板权限' });
    renderWithProviders(<AccessTokenSecretDialog secret={secret} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '复制令牌' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('复制失败，请检查浏览器剪贴板权限');
    expect(screen.getByLabelText('新访问令牌')).toHaveValue(TOKEN);
  });
});
