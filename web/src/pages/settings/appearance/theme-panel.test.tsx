import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { THEME_KEY } from '@/lib/theme';
import { renderWithProviders } from '@/test/utils';
import { ThemePanel } from './theme-panel';

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

describe('主题面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it('三态切换即时生效并写入本地主题键', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    expect(screen.getByTestId('action-theme-auto')).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByTestId('action-theme-dark'));
    expect(screen.getByTestId('action-theme-dark')).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：深色');
    expect(toastMocks.success).toHaveBeenCalledWith('已切换为深色主题');

    await user.click(screen.getByTestId('action-theme-light'));
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：浅色');
  });
});
