import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeAiUsage, makeTraffic, makeTrafficAi } from './logs-fixtures';
import { AiUsageTab } from './ai-tab';

const apiMocks = vi.hoisted(() => ({ trafficStats: vi.fn(), aiUsage: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.trafficStats.mockResolvedValue(makeTraffic());
  apiMocks.aiUsage.mockResolvedValue(makeAiUsage());
});

describe('AI 消耗读数与筛选', () => {
  it('展示预算、费用与 Token 读数，并从 URL 恢复预算筛选', async () => {
    renderWithProviders(<AiUsageTab />, {
      route: '/logs?tab=ai&budgetScope=model&budgetPeriod=month&range=7d',
    });

    await waitFor(() =>
      expect(apiMocks.aiUsage).toHaveBeenCalledWith({ scope: 'model', period: 'month' }),
    );
    expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '7d' });
    expect(await screen.findByText('预算与限额')).toBeInTheDocument();
    expect(await screen.findByTestId('ai-budget-table')).toBeInTheDocument();
    expect(screen.getByText('总费用')).toBeInTheDocument();
    expect(screen.getByText('调用指标')).toBeInTheDocument();
    expect(screen.getByText('Token 用量')).toBeInTheDocument();
    expect(screen.getByText('渠道与模型明细')).toBeInTheDocument();
  });

  it('切换预算 scope 与周期写入 URL', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    await waitFor(() =>
      expect(apiMocks.aiUsage).toHaveBeenCalledWith({ scope: 'aggregate', period: 'day' }),
    );

    await user.click(screen.getByRole('button', { name: '模型' }));
    await waitFor(() =>
      expect(apiMocks.aiUsage).toHaveBeenCalledWith({ scope: 'model', period: 'day' }),
    );
    await user.click(screen.getByRole('button', { name: '月' }));
    await waitFor(() =>
      expect(apiMocks.aiUsage).toHaveBeenCalledWith({ scope: 'model', period: 'month' }),
    );
  });
});

describe('AI 消耗空状态与错误', () => {
  it('没有 AI 调用时仍展示预算面板和空状态', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({ ai: makeTrafficAi({ requests: 0, channels: [], series: [] }) }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });

    expect(await screen.findByText('还没有 AI 聚合调用')).toBeInTheDocument();
    expect(screen.getByText('预算与限额')).toBeInTheDocument();
    expect(screen.queryByText('Token 用量')).not.toBeInTheDocument();
  });

  it('预算读取失败可重试，AI 统计失败可重试', async () => {
    const user = userEvent.setup();
    apiMocks.aiUsage.mockRejectedValueOnce(new Error('预算接口不可用'));
    apiMocks.trafficStats.mockRejectedValueOnce(new Error('AI 统计不可用'));
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });

    const budgetError = await screen.findByText('预算用量读取失败');
    const trafficError = await screen.findByText('AI 消耗加载失败');

    const budgetAlert = budgetError.closest('[role="alert"]') as HTMLElement;
    await user.click(within(budgetAlert).getByRole('button', { name: /重试/ }));
    await waitFor(() => expect(apiMocks.aiUsage).toHaveBeenCalledTimes(2));

    const trafficAlert = trafficError.closest('[role="alert"]') as HTMLElement;
    await user.click(within(trafficAlert).getByRole('button', { name: /重试/ }));
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledTimes(2));
  });
});

describe('AC7-3 旧记录标注与总费用说明', () => {
  it('无旧记录：新口径句，不出现旧记录标注', async () => {
    apiMocks.trafficStats.mockResolvedValue(makeTraffic());
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const hint = await screen.findByText(/费用以请求完成时的记录为准/);
    expect(hint.textContent).toContain('改价只影响之后的请求');
    expect(screen.queryByText(/旧记录/)).toBeNull();
  });

  it('有旧记录：总计说明与渠道行各标一次，partial 标记照旧', async () => {
    const base = makeTrafficAi();
    const defaultChannel = (base.channels as Record<string, unknown>[])[0];
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({
          legacyCostRequests: 3,
          channels: [
            { ...defaultChannel, legacyCostRequests: 3, costPartial: true, costStatus: 'partial' },
          ],
        }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const hint = await screen.findByText(/费用以请求完成时的记录为准/);
    expect(hint.textContent).toContain('含 3 条旧记录按当前价格估算。');
    // 表格与移动卡片两套渲染都在 DOM 里，取全部实例逐个断言。
    const notes = await screen.findAllByTestId('ai-channel-legacy-cost');
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) {
      expect(note.textContent).toContain('含 3 条旧记录');
      expect(note).toHaveAttribute('title', '含 3 条旧记录按当前价格估算');
    }
    expect(screen.getAllByText('部分估算').length).toBeGreaterThan(0);
    expect(screen.getAllByText('下限').length).toBeGreaterThan(0);
  });
});
