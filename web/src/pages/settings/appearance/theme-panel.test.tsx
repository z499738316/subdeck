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

    expect(screen.getByRole('group', { name: '主题' })).toBeInTheDocument();
    expect(screen.getByTestId('action-theme-auto')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-theme-light')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('action-theme-dark')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('action-theme-neon')).toBeNull();
    expect(screen.queryByText('霓虹')).toBeNull();

    const group = screen.getByRole('group', { name: '主题' });
    expect(group.className).toContain('grid-cols-3');
    expect(group.className).not.toContain('grid-cols-4');
  });

  it('面板只保留标题，不再有标题旁小字与面板下说明', () => {
    renderWithProviders(<ThemePanel />);

    expect(screen.getByRole('heading', { name: '主题' })).toBeInTheDocument();
    expect(screen.queryByText('切换即时生效')).toBeNull();
    expect(screen.queryByTestId('theme-current')).toBeNull();
    expect(screen.queryByText(/当前：/)).toBeNull();
    expect(screen.queryByText('跟随系统只决定浅色/深色，不会有第三个主题。')).toBeNull();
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
    expect(toastMocks.success).toHaveBeenCalledWith('已切换为深色主题');
  });

  it('切回跟随系统：toast 说明当前解析结果', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-light'));
    await user.click(screen.getByTestId('action-theme-auto'));

    expect(localStorage.getItem(THEME_KEY)).toBe('auto');
    expect(toastMocks.success).toHaveBeenLastCalledWith('已跟随系统（当前深色）');
  });

  it('浅色仍沿用原有 toast 文案', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ThemePanel />);

    await user.click(screen.getByTestId('action-theme-light'));
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    expect(toastMocks.success).toHaveBeenCalledWith('已切换为浅色主题');
  });
});
