import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { makeAccessLog, makeAccessPage, makeAiAccessLog, makeTraffic } from './logs-fixtures';
import { AccessLogsTab } from './access-logs-tab';

const apiMocks = vi.hoisted(() => ({ accessLogs: vi.fn(), trafficStats: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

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

function renderAccess(route = '/logs?tab=access') {
  return renderWithProviders(
    <>
      <LocationProbe />
      <AccessLogsTab />
    </>,
    { route },
  );
}

const COMBO = encodeURIComponent(JSON.stringify(['id:1', 'gpt-4o-mini']));

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.trafficStats.mockResolvedValue(makeTraffic());
  apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [makeAccessLog()] }));
});

describe('访问日志 URL 筛选', () => {
  it('从 URL 恢复全部筛选并映射组合参数', async () => {
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({ total: 120, page: 2, totalPages: 3, items: [makeAiAccessLog()] }),
    );
    renderAccess(
      `/logs?tab=access&range=30d&kind=ai&status=error&accessQ=req&stream=1&page=2&combo=${COMBO}`,
    );

    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({
          range: '30d',
          kind: 'ai',
          status: 'error',
          q: 'req',
          page: 2,
          pageSize: 50,
          stream: '1',
          resource_id: '1',
          model: 'gpt-4o-mini',
        }),
      ),
    );
    expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '30d' });
    expect(screen.getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('searchbox', { name: '搜索访问日志' })).toHaveValue('req');
    expect(screen.getByRole('checkbox', { name: '只看流式' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: '渠道 · 模型' })).toBeInTheDocument();
  });

  it('切换范围写入 URL 并重新请求', async () => {
    const user = userEvent.setup();
    renderAccess();
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: '24 小时' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '24h', page: 1 }),
      ),
    );
    expect(screen.getByTestId('location').textContent).toContain('range=24h');

    await user.click(screen.getByRole('button', { name: '7 天' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ range: '7d' })),
    );
    expect(screen.getByTestId('location').textContent).not.toContain('range=');
  });
});

describe('访问日志搜索与翻页', () => {
  it('搜索防抖后写入 URL 并请求 q', async () => {
    const user = userEvent.setup();
    renderAccess();
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());

    await user.type(screen.getByRole('searchbox', { name: '搜索访问日志' }), 'main');
    await waitFor(
      () =>
        expect(apiMocks.accessLogs).toHaveBeenCalledWith(
          expect.objectContaining({ q: 'main', page: 1 }),
        ),
      { timeout: 3000 },
    );
    expect(screen.getByTestId('location').textContent).toContain('accessQ=main');
  });

  it('翻页可前进后退并恢复页码', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({ total: 120, page: 1, totalPages: 3, items: [makeAccessLog()] }),
    );
    renderAccess();
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());
    await screen.findByText(/共 120 条/);

    await user.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })),
    );
    expect(screen.getByTestId('location').textContent).toContain('page=2');

    await user.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 1 })),
    );
    expect(screen.getByTestId('location').textContent).not.toContain('page=2');
  });
});

describe('访问日志详情与状态', () => {
  it('详情抽屉展示 AI 字段且过滤敏感键', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [makeAiAccessLog()] }));
    renderAccess();
    const openButtons = await screen.findAllByRole('button', { name: '查看访问日志 #102' });
    await user.click(openButtons[0]);

    const sheet = await screen.findByTestId('sheet-access-log');
    expect(within(sheet).getByText('访问日志详情')).toBeInTheDocument();
    expect(within(sheet).getByText('gpt-4o-mini → gpt-4o-mini-2024')).toBeInTheDocument();
    expect(within(sheet).getByText('主渠道')).toBeInTheDocument();
    expect(within(sheet).getByText('流式')).toBeInTheDocument();
    expect(within(sheet).getByText('req-1')).toBeInTheDocument();
    expect(within(sheet).getByText('示例明细')).toBeInTheDocument();
    expect(sheet).not.toHaveTextContent('sk-should-never-render');
  });

  it('空状态与错误重试', async () => {
    apiMocks.accessLogs.mockResolvedValueOnce(makeAccessPage({ items: [], total: 0 }));
    const first = renderAccess();
    expect((await screen.findAllByText('当前筛选条件下没有访问记录。')).length).toBeGreaterThan(0);
    first.unmount();

    const user = userEvent.setup();
    apiMocks.accessLogs.mockRejectedValueOnce(new Error('访问接口不可用'));
    renderAccess();
    expect((await screen.findAllByText('访问接口不可用')).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /重试/ })[0]);
    expect((await screen.findAllByText('主订阅')).length).toBeGreaterThan(0);
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalledTimes(3));
  });
});
