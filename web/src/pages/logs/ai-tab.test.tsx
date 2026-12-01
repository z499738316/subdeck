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

function totalCard(): HTMLElement {
  const card = screen.getByText('总费用').closest('section');
  expect(card).toBeTruthy();
  return card as HTMLElement;
}

describe('AC7-3 总费用说明（有金额）', () => {
  it('金额数字：口径句、部分估算与未归属并列，不出现旧记录', async () => {
    apiMocks.trafficStats.mockResolvedValue(makeTraffic());
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const hint = await screen.findByText(/费用以请求完成时的记录为准/);
    expect(hint.textContent).toContain('改价只影响之后的请求；以上游账单为准。');
    expect(hint.textContent).toContain('部分请求费用为估算下限。');
    expect(hint.textContent).toContain('未归属请求 2 次，未计入渠道明细。');
    expect(within(totalCard()).getByText('$0.02')).toBeInTheDocument();
    expect(screen.queryByText(/旧记录/)).toBeNull();
    expect(screen.queryByTestId('ai-channel-legacy-cost')).toBeNull();
  });

  it('金额 0：数值 $0，说明只有口径句', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({
          estimatedCost: 0,
          costStatus: 'configured',
          costPartial: false,
          unattributedRequests: 0,
        }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const hint = await screen.findByText(/费用以请求完成时的记录为准/);
    expect(within(totalCard()).getByText('$0')).toBeInTheDocument();
    expect(hint.textContent).not.toContain('部分请求费用为估算下限');
    expect(hint.textContent).not.toContain('未归属请求');
    expect(screen.queryByText(/旧记录/)).toBeNull();
  });
});

describe('AC7-3 总费用说明（无金额）', () => {
  it('金额 null 且无其他提示：数值 —，hint 不渲染', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({
          estimatedCost: null,
          costStatus: 'unconfigured',
          costPartial: false,
          unattributedRequests: 0,
        }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(await screen.findByText('总费用')).toBeInTheDocument();
    expect(within(totalCard()).getByText('—')).toBeInTheDocument();
    expect(screen.queryByText(/费用以请求完成时的记录为准/)).toBeNull();
    expect(screen.queryByText(/旧记录/)).toBeNull();
  });

  it('金额 null + 渠道 costMessage：只显示渠道文案', async () => {
    const base = makeTrafficAi();
    const defaultChannel = (base.channels as Record<string, unknown>[])[0];
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({
          estimatedCost: null,
          costStatus: 'error',
          costPartial: true,
          unattributedRequests: 0,
          channels: [{ ...defaultChannel, costMessage: '存在费用未知的请求，未计入总计' }],
        }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const hint = await screen.findByText(/存在费用未知的请求，未计入总计/);
    expect(hint.textContent).not.toContain('费用以请求完成时的记录为准');
  });
});

describe('AC7-3 渠道费用列', () => {
  it('渠道「下限」照旧，且不出现旧记录标注', async () => {
    const base = makeTrafficAi();
    const defaultChannel = (base.channels as Record<string, unknown>[])[0];
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({
          channels: [
            { ...defaultChannel, estimatedCost: 0.02, costPartial: true, costStatus: 'partial' },
          ],
        }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect((await screen.findAllByText('下限')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('部分估算').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('ai-channel-legacy-cost')).toBeNull();
    expect(screen.queryByText(/旧记录/)).toBeNull();
  });
});

describe('AC7-3 节假日提示', () => {
  it('只展示覆盖数据，不出现缺少年份句', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({
          holidayData: [{ year: 2025, source: 'builtin', sourceLabel: '内置', status: '生效' }],
        }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(await screen.findByText('节假日计费数据：2025 内置（生效）。')).toBeInTheDocument();
    expect(screen.queryByText(/缺少/)).toBeNull();
  });

  it('holidayData 为空时不渲染节假日提示', async () => {
    apiMocks.trafficStats.mockResolvedValue(makeTraffic());
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(await screen.findByText('总费用')).toBeInTheDocument();
    expect(screen.queryByText(/节假日计费数据/)).toBeNull();
  });
});
