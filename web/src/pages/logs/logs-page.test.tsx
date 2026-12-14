import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import {
  makeAccessPage,
  makeAiUsage,
  makeAuditPage,
  makeDeliveriesPage,
  makeSamplingConfig,
  makeSamplingPage,
  makeSettingsResponse,
  makeTraffic,
} from './logs-fixtures';
import LogsPage from './logs-page';

const apiMocks = vi.hoisted(() => ({
  trafficStats: vi.fn(),
  aiUsage: vi.fn(),
  accessLogs: vi.fn(),
  auditLogs: vi.fn(),
  notificationDeliveries: vi.fn(),
  settings: vi.fn(),
  samplingConfig: vi.fn(),
  samplingSamples: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>
        后退
      </button>
      <button type="button" onClick={() => navigate(1)}>
        前进
      </button>
    </div>
  );
}

function renderPage(route = '/logs') {
  return renderWithProviders(
    <>
      <LocationProbe />
      <LogsPage />
    </>,
    { route },
  );
}

function tab(name: RegExp) {
  return screen.getByRole('tab', { name });
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.trafficStats.mockResolvedValue(makeTraffic());
  apiMocks.aiUsage.mockResolvedValue(makeAiUsage());
  apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [] }));
  apiMocks.auditLogs.mockResolvedValue(makeAuditPage({ items: [] }));
  apiMocks.notificationDeliveries.mockResolvedValue(makeDeliveriesPage(3));
  apiMocks.settings.mockResolvedValue(makeSettingsResponse());
  apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig());
  apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(0));
});

describe('统计与日志默认 tab', () => {
  it('默认进入流量且不带 tab 参数', async () => {
    renderPage();
    expect(screen.getByTestId('page-logs')).toBeInTheDocument();
    expect(tab(/流量/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('tab-traffic')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('');
  });

  it('六个 tab 均可直达并从 URL 恢复', async () => {
    const { unmount } = renderPage('/logs?tab=ai');
    expect(tab(/AI 用量/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('tab-ai')).toBeInTheDocument();
    unmount();

    const sampling = renderPage('/logs?tab=sampling');
    expect(tab(/AI 采样/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('tab-sampling')).toBeInTheDocument();
    sampling.unmount();

    const access = renderPage('/logs?tab=access');
    expect(tab(/访问日志/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('tab-access')).toBeInTheDocument();
    access.unmount();

    const audit = renderPage('/logs?tab=audit');
    expect(tab(/操作日志/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('tab-audit')).toBeInTheDocument();
    audit.unmount();

    renderPage('/logs?tab=notify');
    expect(tab(/通知记录/)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('tab-notify')).toBeInTheDocument();
  });
});

describe('统计与日志 tab URL 同步', () => {
  it('点击 tab 写入 URL，切回流量时移除 tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('tab-traffic');

    await user.click(tab(/操作日志/));
    expect(await screen.findByTestId('tab-audit')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toContain('tab=audit');

    await user.click(tab(/流量/));
    expect(await screen.findByTestId('tab-traffic')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).not.toContain('tab=');
  });

  it('非法 tab 用 replace 归一到流量', async () => {
    renderPage('/logs?tab=export');
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('tab='));
    expect(tab(/流量/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('page-logs')).toBeInTheDocument();
  });
});

describe('统计与日志历史与操作', () => {
  it('浏览器前进后退可恢复 tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('tab-traffic');

    await user.click(tab(/操作日志/));
    expect(await screen.findByTestId('tab-audit')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => expect(tab(/流量/)).toHaveAttribute('aria-selected', 'true'));
    expect(await screen.findByTestId('tab-traffic')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '前进' }));
    await waitFor(() => expect(tab(/操作日志/)).toHaveAttribute('aria-selected', 'true'));
    expect(await screen.findByTestId('tab-audit')).toBeInTheDocument();
  });

  it('日志设置与刷新按钮可用', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('tab-traffic');

    await user.click(screen.getByRole('button', { name: '日志设置' }));
    expect(await screen.findByTestId('dialog-log-settings')).toBeInTheDocument();
    expect(apiMocks.settings).toHaveBeenCalled();

    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByTestId('dialog-log-settings')).not.toBeInTheDocument(),
    );

    const before = apiMocks.trafficStats.mock.calls.length;
    await user.click(screen.getByTestId('logs-refresh'));
    await waitFor(() => expect(apiMocks.trafficStats.mock.calls.length).toBeGreaterThan(before));
  });
});
