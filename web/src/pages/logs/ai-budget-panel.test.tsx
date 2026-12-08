import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { AiBudgetPanel } from './ai-budget-panel';
import { AiChannelsTable } from './ai-channels-table';
import { makeAiUsage, makeTrafficAi } from './logs-fixtures';
import { parseAiUsage } from './log-model';

const apiMocks = vi.hoisted(() => ({ aiUsageExport: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function budgetData(overrides: Record<string, unknown> = {}) {
  return { ...parseAiUsage(makeAiUsage() as never), ...overrides };
}

function renderBudget(overrides: Record<string, unknown> = {}) {
  return renderWithProviders(
    <AiBudgetPanel
      data={budgetData(overrides)}
      loading={false}
      error={null}
      onRetry={() => {}}
      scope="aggregate"
      period="day"
      onScope={() => {}}
      onPeriod={() => {}}
    />,
    { route: '/logs?tab=ai' },
  );
}

function stubUrl(): void {
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:mock'),
    revokeObjectURL: vi.fn(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.aiUsageExport.mockResolvedValue({
    blob: new Blob(['csv']),
    filename: 'subdeck-ai-budget-aggregate-day-20261208T000000Z.csv',
    meta: { rows: 12, truncated: false },
  });
});

describe('预算预测与三档刻度', () => {
  it('展示 50%/软阈值/100% 刻度与图例', async () => {
    renderBudget();
    const bars = screen.getAllByRole('progressbar', { name: '预算使用率' });
    expect(bars[0]).toHaveAttribute('aria-valuenow', '60');
    expect(bars[0].getAttribute('aria-valuetext')).toContain('50% 提示到达');
    expect(bars[0].getAttribute('aria-valuetext')).toContain('80% 软告警未到达');
    expect(bars[0].getAttribute('aria-valuetext')).toContain('100% 硬限额未到达');
    expect(screen.getAllByText('50% 提示').length).toBeGreaterThan(0);
    expect(screen.getAllByText('80% 软告警').length).toBeGreaterThan(0);
    expect(screen.getAllByText('100% 硬限额').length).toBeGreaterThan(0);
  });

  it('预测列展示预测使用率与期末信息', async () => {
    renderBudget();
    expect(await screen.findByRole('columnheader', { name: '预测' })).toBeInTheDocument();
    expect(screen.getAllByText('62.5%').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/本周期不会达到限额/).length).toBeGreaterThan(0);
  });
});

it('预测不可用展示周期刚开始文案', async () => {
  renderBudget({
    items: [
      {
        ...budgetData().items[0],
        prediction: {
          status: 'unavailable',
          percent: null,
          projectedTokens: null,
          projectedCost: null,
          limitAt: '',
          elapsedPercent: 3.1,
        },
      },
    ],
  });
  expect((await screen.findAllByText('预测不可用（周期刚开始）')).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/已过 3.1%/).length).toBeGreaterThan(0);
});

it('已耗尽不显示过去时间', async () => {
  renderBudget({
    items: [
      {
        ...budgetData().items[0],
        prediction: {
          status: 'exhausted',
          percent: null,
          projectedTokens: null,
          projectedCost: null,
          limitAt: '',
          elapsedPercent: 60,
        },
      },
    ],
  });
  expect((await screen.findAllByText('已耗尽')).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/限额已用尽/).length).toBeGreaterThan(0);
});

it('无适用限额显示固定文案', async () => {
  renderBudget({
    items: [
      {
        ...budgetData().items[0],
        prediction: {
          status: 'none',
          percent: null,
          projectedTokens: null,
          projectedCost: null,
          limitAt: '',
          elapsedPercent: 60,
        },
      },
    ],
  });
  expect((await screen.findAllByText('无适用限额')).length).toBeGreaterThan(0);
});

describe('刻度合并', () => {
  it('软阈值 50 合并为 50% 软告警', async () => {
    renderBudget({
      items: [
        {
          ...budgetData().items[0],
          softPercent: 50,
          percent: 50,
        },
      ],
    });
    expect((await screen.findAllByText('50% 软告警')).length).toBeGreaterThan(0);
    expect(screen.queryByText('50% 提示')).not.toBeInTheDocument();
  });
});

describe('预算导出按钮', () => {
  it('空报表禁用并提示', async () => {
    const empty = renderWithProviders(
      <AiBudgetPanel
        data={budgetData({ items: [] })}
        loading={false}
        error={null}
        onRetry={() => {}}
        scope="model"
        period="month"
        onScope={() => {}}
        onPeriod={() => {}}
      />,
      { route: '/logs?tab=ai' },
    );
    const disabled = await screen.findByRole('button', { name: '导出预算与限额 CSV' });
    expect(disabled).toBeDisabled();
    expect(screen.getAllByText(/当前筛选没有可导出的数据/).length).toBeGreaterThan(0);
    empty.unmount();
  });

  it('非空点击按当前筛选导出且不弹成功提示', async () => {
    const user = userEvent.setup();
    stubUrl();
    renderBudget();
    await user.click(await screen.findByRole('button', { name: '导出预算与限额 CSV' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageExport).toHaveBeenCalledWith({
        section: 'budget',
        scope: 'aggregate',
        period: 'day',
      }),
    );
    expect(toastMocks.success).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('截断时展示 warn toast', async () => {
    const user = userEvent.setup();
    apiMocks.aiUsageExport.mockResolvedValue({
      blob: new Blob(['csv']),
      filename: 'x.csv',
      meta: { rows: 20_000, truncated: true },
    });
    stubUrl();
    renderBudget();
    await user.click(await screen.findByRole('button', { name: '导出预算与限额 CSV' }));
    await waitFor(() =>
      expect(toastMocks.warn).toHaveBeenCalledWith('导出达到 20,000 行上限，文件只含前 20,000 行'),
    );
    vi.unstubAllGlobals();
  });
});

describe('渠道导出', () => {
  it('导出全部组合；空行禁用', async () => {
    const user = userEvent.setup();
    stubUrl();
    const { unmount } = renderWithProviders(<AiChannelsTable channels={[]} range="24h" />, {
      route: '/logs?tab=ai',
    });
    expect(await screen.findByRole('button', { name: '导出渠道与模型明细 CSV' })).toBeDisabled();
    unmount();

    const channels = makeTrafficAi().channels as never;
    renderWithProviders(<AiChannelsTable channels={channels} range="7d" />, {
      route: '/logs?tab=ai',
    });
    await user.click(await screen.findByRole('button', { name: '导出渠道与模型明细 CSV' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageExport).toHaveBeenCalledWith({
        section: 'channels',
        range: '7d',
      }),
    );
    expect(
      within(screen.getByTestId('ai-channels-table')).getAllByText(/渠道/).length,
    ).toBeGreaterThan(0);
    vi.unstubAllGlobals();
  });
});
