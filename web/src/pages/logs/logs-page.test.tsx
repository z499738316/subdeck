import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import {
  makeAccessPage,
  makeAiKeyUsage,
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
  aiUsageKeys: vi.fn(),
  accessLogs: vi.fn(),
  auditLogs: vi.fn(),
  notificationDeliveries: vi.fn(),
  settings: vi.fn(),
  samplingConfig: vi.fn(),
  samplingSamples: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <output data-testid="nav-type">{navigationType}</output>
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
  apiMocks.aiUsageKeys.mockResolvedValue(makeAiKeyUsage());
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

describe('F12 跨 tab：访问 365d 切流量与 AI', () => {
  it('访问日志 365d 切到流量/AI：移除 range 与 page、提示一次，后退可恢复', async () => {
    const user = userEvent.setup();
    apiMocks.settings.mockResolvedValue(makeSettingsResponse('365'));
    renderPage('/logs?tab=access&range=365d&page=2&accessQ=x&sampleRange=6h');
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '365d', page: 2, q: 'x' }),
      ),
    );

    await user.click(tab(/流量/));
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '24h' }));
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).not.toContain('tab=');
      expect(search).toContain('sampleRange=6h');
      expect(search).toContain('accessQ=x');
    });
    expect(screen.getByRole('button', { name: '24 小时' })).toHaveAttribute('aria-pressed', 'true');
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('该页签不支持原时间范围', '使用默认范围：24 小时');
    expect(screen.getByTestId('nav-type').textContent).toBe('PUSH');

    await user.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => expect(tab(/访问日志/)).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).toContain('tab=access');
      expect(search).toContain('range=365d');
      expect(search).toContain('page=2');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);

    await user.click(tab(/AI 用量/));
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).toContain('tab=ai');
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('sampleRange=6h');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(2);
    expect(toastMocks.info).toHaveBeenLastCalledWith(
      '该页签不支持原时间范围',
      '使用默认范围：24 小时',
    );
  });
});

describe('F12 跨 tab：操作日志 90d 切流量', () => {
  it('操作日志 90d 切到流量移除 range 并保留筛选，后退恢复范围', async () => {
    const user = userEvent.setup();
    renderPage('/logs?tab=audit&range=90d&page=2&auditQ=admin&sampleRange=6h');
    await waitFor(() =>
      expect(apiMocks.auditLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '90d', q: 'admin', page: 2 }),
      ),
    );

    await user.click(tab(/流量/));
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '24h' }));
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).not.toContain('tab=');
      expect(search).toContain('auditQ=admin');
      expect(search).toContain('sampleRange=6h');
    });
    expect(toastMocks.info).toHaveBeenCalledWith('该页签不支持原时间范围', '使用默认范围：24 小时');
    expect(toastMocks.info).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => expect(tab(/操作日志/)).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('range=90d'));
  });
});

describe('F12 跨 tab：7d 保留与 page 重置', () => {
  it('访问日志 7d 切到流量保留 range=7d、只重置 page 且不提示', async () => {
    const user = userEvent.setup();
    renderPage('/logs?tab=access&range=7d&page=2&accessQ=x');
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '7d', page: 2 }),
      ),
    );

    await user.click(tab(/流量/));
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '7d' }));
    const search = screen.getByTestId('location').textContent || '';
    expect(search).toContain('range=7d');
    expect(search).toContain('accessQ=x');
    expect(search).not.toContain('page=');
    expect(screen.getByRole('button', { name: '7 天' })).toHaveAttribute('aria-pressed', 'true');
    expect(toastMocks.info).not.toHaveBeenCalled();
  });
});

describe('F12 跨 tab：采样与通知移除 range', () => {
  it('切到采样/通知移除 range 并保留 sampleRange，采样按自身范围请求', async () => {
    const user = userEvent.setup();
    apiMocks.samplingConfig.mockResolvedValue(makeSamplingConfig({ enabled: true }));
    apiMocks.samplingSamples.mockResolvedValue(makeSamplingPage(1));
    renderPage('/logs?tab=access&range=7d&page=2&sampleRange=6h&accessQ=x');
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());

    await user.click(tab(/AI 采样/));
    await waitFor(() =>
      expect(apiMocks.samplingSamples).toHaveBeenCalledWith(
        expect.objectContaining({ range: '6h', page: 1 }),
        expect.anything(),
      ),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).toContain('tab=sampling');
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('sampleRange=6h');
      expect(search).toContain('accessQ=x');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('AI 采样使用独立的采样范围');

    await user.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => expect(tab(/访问日志/)).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('range=7d'));

    await user.click(tab(/通知记录/));
    await waitFor(() =>
      expect(apiMocks.notificationDeliveries).toHaveBeenCalledWith({ page: 1, pageSize: 20 }),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).toContain('tab=notify');
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('sampleRange=6h');
      expect(search).toContain('accessQ=x');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(2);
    expect(toastMocks.info).toHaveBeenLastCalledWith(
      '通知记录固定查看最近 30 天，没有时间范围筛选',
    );
  });
});

describe('F12 直接加载非法 range', () => {
  it('默认请求、replace 清理一次并保留其他参数', async () => {
    renderPage('/logs?tab=traffic&range=90d&page=3&q=x&sampleRange=6h');
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '24h' }));
    expect(apiMocks.trafficStats).not.toHaveBeenCalledWith({ range: '90d' });
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('q=x');
      expect(search).toContain('sampleRange=6h');
    });
    expect(screen.getByRole('button', { name: '24 小时' })).toHaveAttribute('aria-pressed', 'true');
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('该页签不支持原时间范围', '使用默认范围：24 小时');
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });
});

describe('F12 浏览器前进后退恢复范围', () => {
  it('后退恢复访问日志与 range，前进恢复流量与 range', async () => {
    const user = userEvent.setup();
    renderPage('/logs?tab=traffic&range=7d');
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '7d' }));

    await user.click(tab(/访问日志/));
    await waitFor(() => expect(tab(/访问日志/)).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('range=7d'));

    await user.click(tab(/流量/));
    await waitFor(() => expect(tab(/流量/)).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByTestId('location').textContent).not.toContain('tab=');
    expect(screen.getByTestId('location').textContent).toContain('range=7d');

    await user.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => expect(tab(/访问日志/)).toHaveAttribute('aria-selected', 'true'));
    const backSearch = screen.getByTestId('location').textContent || '';
    expect(backSearch).toContain('tab=access');
    expect(backSearch).toContain('range=7d');

    await user.click(screen.getByRole('button', { name: '前进' }));
    await waitFor(() => expect(tab(/流量/)).toHaveAttribute('aria-selected', 'true'));
    const forwardSearch = screen.getByTestId('location').textContent || '';
    expect(forwardSearch).not.toContain('tab=');
    expect(forwardSearch).toContain('range=7d');
  });
});
