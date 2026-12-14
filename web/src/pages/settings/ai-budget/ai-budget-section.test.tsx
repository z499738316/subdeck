import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeSettingsResponse } from '../settings-fixtures';
import { AiBudgetSection } from './ai-budget-section';

const apiMocks = vi.hoisted(() => ({ saveSettings: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

describe('AI 预算面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('默认开启，关闭后保存 aiBudgetEnforcement 并跳转日志', async () => {
    const user = userEvent.setup();
    apiMocks.saveSettings.mockResolvedValue(makeSettingsResponse({ aiBudgetEnforcement: false }));
    renderWithProviders(<AiBudgetSection defaultEnabled />);

    const toggle = screen.getByTestId('field-ai-budget-enforcement');
    expect(toggle).toHaveAttribute('data-state', 'checked');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('data-state', 'unchecked');
    await user.click(screen.getByTestId('action-save-ai-budget'));

    await waitFor(() =>
      expect(apiMocks.saveSettings).toHaveBeenCalledWith({ aiBudgetEnforcement: false }),
    );
    expect(await screen.findByText('预算执行开关已保存')).toBeInTheDocument();
    expect(screen.getByTestId('link-ai-budget-logs')).toHaveAttribute('href', '/logs?tab=ai');
  });
});
