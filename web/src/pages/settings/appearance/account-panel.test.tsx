import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import { AccountPanel } from './account-panel';

vi.mock('@/lib/api', () => ({ api: { logout: vi.fn() } }));

describe('登录状态面板', () => {
  it('只显示用户名与退出按钮，不再有标题旁小字与说明', () => {
    renderWithProviders(<AccountPanel username="admin" />);

    expect(screen.getByRole('heading', { name: '登录状态' })).toBeInTheDocument();
    expect(screen.getByText('admin')).toHaveAttribute('title', 'admin');
    expect(screen.getByTestId('action-logout')).toHaveTextContent('退出登录');
    expect(screen.queryByText('当前账号')).toBeNull();
    expect(screen.queryByText('退出登录后需要重新验证；已保存的会话令牌会同时清理。')).toBeNull();
  });

  it('账号读取失败时保留可读 alert', () => {
    renderWithProviders(<AccountPanel username="" />);

    expect(screen.getByRole('alert')).toHaveTextContent('当前账号信息读取失败，可刷新页面重试。');
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
