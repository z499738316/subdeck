import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import ServicesPage from './services-page';

const apiMocks = vi.hoisted(() => ({
  familyServices: vi.fn(),
  familyStatus: vi.fn(),
  clientStatus: vi.fn(),
  clientLabels: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const statusPage = {
  enabled: true,
  slug: 'status',
  hasToken: true,
  maskedToken: 'ab****yz',
  publicPath: '/status/status',
};

describe('接入与状态页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.familyServices.mockResolvedValue({
      items: [],
      probeEnabled: true,
      statusPage,
    });
    apiMocks.familyStatus.mockResolvedValue({
      probeEnabled: true,
      statusPage,
      overall: 'online',
      updatedAt: new Date().toISOString(),
      counts: { online: 0, auth: 0, error: 0, offline: 0, unknown: 0, disabled: 0 },
      total: 0,
    });
    apiMocks.clientStatus.mockResolvedValue({
      days: 7,
      updatedAt: new Date().toISOString(),
      totalRequests: 0,
      entries: [],
    });
    apiMocks.clientLabels.mockResolvedValue({ labels: [] });
  });

  it('默认家庭服务 tab，路径即 tab', async () => {
    renderWithProviders(<ServicesPage />, { route: '/services' });
    expect(screen.getByTestId('page-services')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '家庭服务' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('family-services')).toBeInTheDocument();
  });

  it('切换客户端 tab 后展示客户端接入', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ServicesPage />, { route: '/services/family' });
    await screen.findByTestId('family-services');
    await user.click(screen.getByRole('tab', { name: '客户端接入' }));
    expect(await screen.findByTestId('clients-section')).toBeInTheDocument();
    expect(screen.queryByTestId('family-services')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '客户端接入' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('直接打开 clients 路由恢复对应 tab', async () => {
    renderWithProviders(<ServicesPage />, { route: '/services/clients' });
    expect(screen.getByRole('tab', { name: '客户端接入' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByTestId('clients-section')).toBeInTheDocument();
  });
});
