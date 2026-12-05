import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import { AboutSection } from './about-section';

const apiMocks = vi.hoisted(() => ({ me: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

describe('关于面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.me.mockResolvedValue({
      data: {
        authenticated: true,
        initialized: true,
        version: '1.32.1',
        username: 'admin',
        icpNumber: '',
        policeNumber: '',
      },
    });
  });

  it('展示版本、简介与 Nikki/TVBox/AI 标签，不出现敏感路径', async () => {
    renderWithProviders(<AboutSection />);

    await waitFor(() => expect(screen.getByTestId('about-version')).toHaveTextContent('v1.32.1'));
    const heading = screen.getByRole('heading', { name: 'subdeck' });
    expect(heading).toBeInTheDocument();
    expect(heading.querySelector('[data-testid="brand-logo"]')).toHaveAttribute('width', '24');
    expect(heading.querySelector('[data-testid="brand-wordmark"]')).toHaveAttribute(
      'data-size',
      'xl',
    );
    expect(screen.queryByText('Sub-Deck v1.32.1')).toBeNull();
    expect(screen.getByText(/自托管配置管理/)).toBeInTheDocument();
    expect(screen.getByText('Nikki')).toBeInTheDocument();
    expect(screen.getByText('TVBox')).toBeInTheDocument();
    expect(screen.getByText('AI')).toBeInTheDocument();
    const text = screen.getByTestId('panel-about').textContent ?? '';
    expect(text).not.toMatch(/\/data\/|secret|token|password/i);
    expect(text).toContain('SQLite');
  });
});
