import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setThemeMode, THEME_KEY } from '@/lib/theme';
import { renderWithProviders } from '@/test/utils';
import { ThemePanel } from './theme-panel';

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setThemeMode('auto');
});
afterEach(() => {
  localStorage.clear();
});

describe('主题面板渲染', () => {
  it('四态渲染：默认跟随系统，霓虹为第四个可选项', () => {
    renderWithProviders(<ThemePanel />);

    expect(screen.getByTestId('action-theme-auto')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-theme-light')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('action-theme-dark')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('action-theme-neon')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('action-theme-neon')).toHaveTextContent('霓虹');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：跟随系统（实际深色）');

    const group = screen.getByRole('group', { name: '主题' });
    expect(group.className).toContain('grid-cols-2');
    expect(group.className).toContain('min-[480px]:grid-cols-4');
    expect(
      screen.getByText('默认跟随系统；霓虹为可选深色主题，光效较强，可在系统设置中减少动效。'),
    ).toBeInTheDocument();
  });
});

describe('主题面板切换', () => {
  it('切换霓虹：即时生效、写入本地主题键并 toast', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-neon'));

    expect(screen.getByTestId('action-theme-neon')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-theme-auto')).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(THEME_KEY)).toBe('neon');
    expect(document.documentElement.getAttribute('data-theme')).toBe('neon');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：霓虹');
    expect(toastMocks.success).toHaveBeenCalledWith('已切换到霓虹主题');
  });

  it('切回跟随系统：toast 说明当前解析结果', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-neon'));
    await user.click(screen.getByTestId('action-theme-auto'));

    expect(localStorage.getItem(THEME_KEY)).toBe('auto');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：跟随系统（实际深色）');
    expect(toastMocks.success).toHaveBeenLastCalledWith('已跟随系统（当前深色）');
  });

  it('浅色/深色仍沿用原有 toast 文案', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-dark'));
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：深色');
    expect(toastMocks.success).toHaveBeenCalledWith('已切换为深色主题');

    await user.click(screen.getByTestId('action-theme-light'));
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：浅色');
    expect(toastMocks.success).toHaveBeenCalledWith('已切换为浅色主题');
  });
});
