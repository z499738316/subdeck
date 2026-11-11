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
  it('三态渲染：跟随系统/浅色/深色，不再有霓虹', () => {
    renderWithProviders(<ThemePanel />);

    expect(screen.getByTestId('action-theme-auto')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-theme-light')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('action-theme-dark')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('action-theme-neon')).toBeNull();
    expect(screen.queryByText('霓虹')).toBeNull();
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：跟随系统（实际深色）');

    const group = screen.getByRole('group', { name: '主题' });
    expect(group.className).toContain('grid-cols-3');
    expect(group.className).not.toContain('grid-cols-4');
    expect(screen.getByText('跟随系统只决定浅色/深色，不会有第三个主题。')).toBeInTheDocument();
  });
});

describe('主题面板切换', () => {
  it('切换深色：即时生效、写入本地主题键并 toast', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-dark'));

    expect(screen.getByTestId('action-theme-dark')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-theme-auto')).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：深色');
    expect(toastMocks.success).toHaveBeenCalledWith('已切换为深色主题');
  });

  it('切回跟随系统：toast 说明当前解析结果', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-light'));
    await user.click(screen.getByTestId('action-theme-auto'));

    expect(localStorage.getItem(THEME_KEY)).toBe('auto');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：跟随系统（实际深色）');
    expect(toastMocks.success).toHaveBeenLastCalledWith('已跟随系统（当前深色）');
  });

  it('浅色仍沿用原有 toast 文案', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-light'));
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    expect(screen.getByTestId('theme-current')).toHaveTextContent('当前：浅色');
    expect(toastMocks.success).toHaveBeenCalledWith('已切换为浅色主题');
  });
});
