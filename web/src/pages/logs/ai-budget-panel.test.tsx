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

function renderBudget(
  overrides: Record<string, unknown> = {},
  options: { scope?: 'aggregate' | 'model' | 'key'; period?: 'day' | 'month' } = {},
) {
  return renderWithProviders(
    <AiBudgetPanel
      data={budgetData(overrides)}
      loading={false}
      error={null}
      onRetry={() => {}}
      scope={options.scope ?? 'aggregate'}
      period={options.period ?? 'day'}
      onScope={() => {}}
      onPeriod={() => {}}
    />,
    { route: '/logs?tab=ai' },
  );
}

function rawBudgetRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = (makeAiUsage().data as Record<string, unknown>[])[0];
  return {
    ...base,
    scope: 'key',
    scopeId: 7,
    name: '手机',
    aggregateId: 1,
    aggregateName: '主聚合',
    keyId: 7,
    keyName: '手机',
    keyMask: '****abcd',
    keyEnabled: true,
    hardAction: 'reject',
    ...overrides,
  };
}

function keyBudgetData(
  rows: Record<string, unknown>[] = [rawBudgetRow()],
  top: Record<string, unknown> = {},
) {
  const base = makeAiUsage();
  const baseMeta = base.meta as Record<string, unknown>;
  const meta = {
    ...baseMeta,
    scope: 'key',
    ...(top.enforcement !== undefined ? { enforcement: top.enforcement } : {}),
    ...((top.meta as Record<string, unknown> | undefined) ?? {}),
  };
  const rest = { ...top };
  delete rest.enforcement;
  delete rest.meta;
  delete rest.data;
  return parseAiUsage({ ...base, ...rest, data: rows, meta } as never);
}

function renderKeyBudget(
  rows: Record<string, unknown>[] = [rawBudgetRow()],
  top: Record<string, unknown> = {},
  options: { period?: 'day' | 'month' } = {},
) {
  return renderWithProviders(
    <AiBudgetPanel
      data={keyBudgetData(rows, top)}
      loading={false}
      error={null}
      onRetry={() => {}}
      scope="key"
      period={options.period ?? 'day'}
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

describe('预算与限额 · 密钥范围', () => {
  it('范围 chips 顺序为 聚合/模型/密钥 + 分隔线 + 日/月 + 导出', async () => {
    renderKeyBudget();
    await screen.findByTestId('ai-budget-table');
    const panel = screen.getByText('预算与限额').closest('section')!;
    const chips = within(panel)
      .getAllByRole('button')
      .map((button) => button.textContent?.trim())
      .filter(
        (text) =>
          text === '聚合' || text === '模型' || text === '密钥' || text === '日' || text === '月',
      );
    expect(chips).toEqual(['聚合', '模型', '密钥', '日', '月']);
    expect(within(panel).getByRole('button', { name: '密钥' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('目标列展示密钥名称/掩码、聚合名、周期、动作与密钥停用', async () => {
    renderKeyBudget([
      rawBudgetRow({ keyName: '主密钥', keyMask: '****abcd' }),
      rawBudgetRow({
        keyId: 8,
        keyName: '备用密钥',
        keyMask: '',
        keyEnabled: false,
        period: 'month',
        hardAction: 'warn',
        aggregateName: '备用聚合',
      }),
    ]);
    const table = await screen.findByTestId('ai-budget-table');
    expect(within(table).getAllByText('主密钥')[0]).toHaveClass('font-semibold', 'truncate');
    expect(within(table).getAllByText('****abcd').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('主聚合 · 按日 · 超限拒绝（429）').length).toBeGreaterThan(0);
    expect(
      within(table).getAllByText('备用聚合 · 按月 · 超限仅告警 · 密钥停用').length,
    ).toBeGreaterThan(0);
    expect(within(table).getAllByText('—').length).toBeGreaterThan(0);
  });

  it('密钥范围导出按 scope=key 与当前周期', async () => {
    const user = userEvent.setup();
    stubUrl();
    renderKeyBudget([rawBudgetRow()], {}, { period: 'month' });
    await user.click(await screen.findByRole('button', { name: '导出预算与限额 CSV' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageExport).toHaveBeenCalledWith({
        section: 'budget',
        scope: 'key',
        period: 'month',
      }),
    );
    vi.unstubAllGlobals();
  });
});

describe('预算与限额 · 密钥范围空态与页脚', () => {
  it('密钥范围空态提供查看 AI 聚合链接，聚合范围保持原空态', async () => {
    const keyView = renderWithProviders(
      <AiBudgetPanel
        data={keyBudgetData([], { data: [] })}
        loading={false}
        error={null}
        onRetry={() => {}}
        scope="key"
        period="day"
        onScope={() => {}}
        onPeriod={() => {}}
      />,
      { route: '/logs?tab=ai' },
    );
    expect(await screen.findByText('尚未配置密钥限额')).toBeInTheDocument();
    expect(
      screen.getByText('在 AI 聚合的访问密钥里启用费用/用量限额后，这里会显示用量与告警。'),
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '查看 AI 聚合' });
    expect(link).toHaveAttribute('href', '/aggregates?kind=ai');
    expect(screen.queryByText('尚未配置预算')).not.toBeInTheDocument();
    keyView.unmount();

    renderBudget({ items: [] });
    expect(await screen.findByText('尚未配置预算')).toBeInTheDocument();
    expect(screen.queryByText('尚未配置密钥限额')).not.toBeInTheDocument();
  });

  it('密钥范围页脚追加累计口径，聚合范围不显示；全局关闭提示对密钥范围生效', async () => {
    const keyView = renderKeyBudget([rawBudgetRow()], { enforcement: false });
    expect(
      await screen.findByText('密钥限额启用后从后续请求累计，不回算启用前同周期用量。'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('预算执行已在全局关闭：不会返回 429 或告警，但用量仍会继续计数。'),
    ).toBeInTheDocument();
    keyView.unmount();

    renderBudget();
    await screen.findByTestId('ai-budget-table');
    expect(
      screen.queryByText('密钥限额启用后从后续请求累计，不回算启用前同周期用量。'),
    ).not.toBeInTheDocument();
  });
});

describe('预算与限额 · 密钥范围状态与解析', () => {
  it('状态标签文案去「已」：超限 / 暂停', async () => {
    renderKeyBudget([
      rawBudgetRow({ keyId: 7, keyName: '超限密钥', status: 'limit', percent: 120 }),
      rawBudgetRow({ keyId: 8, keyName: '暂停密钥', status: 'paused', active: false }),
    ]);
    await screen.findByTestId('ai-budget-table');
    expect(screen.getAllByText('超限').length).toBeGreaterThan(0);
    expect(screen.getAllByText('暂停').length).toBeGreaterThan(0);
    expect(screen.queryByText('已超限')).not.toBeInTheDocument();
    expect(screen.queryByText('已暂停')).not.toBeInTheDocument();
  });

  it('parseAiUsage 解析密钥可选字段，缺失时保持 undefined', () => {
    const parsed = keyBudgetData();
    expect(parsed.scope).toBe('key');
    expect(parsed.items[0]).toMatchObject({
      aggregateId: 1,
      aggregateName: '主聚合',
      keyId: 7,
      keyName: '手机',
      keyMask: '****abcd',
      keyEnabled: true,
    });

    const aggregate = parseAiUsage(makeAiUsage() as never);
    expect(aggregate.items[0].aggregateId).toBeUndefined();
    expect(aggregate.items[0].keyName).toBeUndefined();
    expect(aggregate.items[0].keyEnabled).toBeUndefined();
  });
});
