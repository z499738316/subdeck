import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import {
  makeAiAggregateRow,
  makeAiKeyUsage,
  makeAiUsage,
  makeTraffic,
  makeTrafficAi,
} from './logs-fixtures';
import { AiUsageTab } from './ai-tab';

const apiMocks = vi.hoisted(() => ({
  trafficStats: vi.fn(),
  aiUsage: vi.fn(),
  aiUsageKeys: vi.fn(),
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
  const navigationType = useNavigationType();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <output data-testid="nav-type">{navigationType}</output>
    </div>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.trafficStats.mockResolvedValue(makeTraffic());
  apiMocks.aiUsage.mockResolvedValue(makeAiUsage());
  apiMocks.aiUsageKeys.mockResolvedValue(makeAiKeyUsage());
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
    renderWithProviders(
      <>
        <LocationProbe />
        <AiUsageTab />
      </>,
      { route: '/logs?tab=ai' },
    );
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
    await user.click(screen.getByRole('button', { name: '密钥' }));
    await waitFor(() =>
      expect(apiMocks.aiUsage).toHaveBeenCalledWith({ scope: 'key', period: 'month' }),
    );
    expect(screen.getByTestId('location').textContent).toContain('budgetScope=key');
  });

  it('URL budgetScope=key 恢复密钥预算范围', async () => {
    renderWithProviders(<AiUsageTab />, {
      route: '/logs?tab=ai&budgetScope=key&budgetPeriod=month',
    });
    await waitFor(() =>
      expect(apiMocks.aiUsage).toHaveBeenCalledWith({ scope: 'key', period: 'month' }),
    );
    expect(await screen.findByRole('button', { name: '密钥' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

describe('按访问密钥表格接入', () => {
  it('位于聚合明细之后、渠道与模型明细之前，并加载当前范围密钥用量', async () => {
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai&range=7d' });
    const table = await screen.findByTestId('ai-keys-table');
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenCalledWith({
        range: '7d',
        page: 1,
        pageSize: 20,
      }),
    );
    const aggregates = screen.getByText('聚合明细').closest('section')!;
    const keyPanel = screen.getByText('按访问密钥').closest('section')!;
    const channels = screen.getByText('渠道与模型明细').closest('section')!;
    expect(
      aggregates.compareDocumentPosition(keyPanel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      keyPanel.compareDocumentPosition(channels) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(table).toBeInTheDocument();
  });
});

describe('按访问密钥表格接入 · 空态与范围切换', () => {
  it('无 AI 调用时沿用全局空态且不请求密钥用量', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({ ai: makeTrafficAi({ requests: 0, channels: [], series: [] }) }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(await screen.findByText('还没有 AI 聚合调用')).toBeInTheDocument();
    expect(screen.queryByText('按访问密钥')).not.toBeInTheDocument();
    expect(apiMocks.aiUsageKeys).not.toHaveBeenCalled();
  });

  it('切换范围回第 1 页并清除 keyPage，保留 keyAggregate', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <LocationProbe />
        <AiUsageTab />
      </>,
      { route: '/logs?tab=ai&range=7d&keyAggregate=2&keyPage=2' },
    );
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '7d' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenCalledWith({
        range: '7d',
        aggregateId: 2,
        page: 2,
        pageSize: 20,
      }),
    );
    await user.click(screen.getByRole('button', { name: '30 天' }));
    await waitFor(() =>
      expect(apiMocks.aiUsageKeys).toHaveBeenLastCalledWith({
        range: '30d',
        aggregateId: 2,
        page: 1,
        pageSize: 20,
      }),
    );
    const search = screen.getByTestId('location').textContent || '';
    expect(search).not.toContain('keyPage=');
    expect(search).toContain('keyAggregate=2');
    expect(search).toContain('range=30d');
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

function trafficWithAggregates(aggregates: Record<string, unknown>[], unattributed = 0) {
  return makeTraffic({
    ai: makeTrafficAi({ aggregates, unattributedAggregateRequests: unattributed }),
  });
}

/* 后端按 requests 降序返回；前端按返回顺序渲染（02 §3）。 */
const ORDERED_AGGREGATE_ROWS = [
  makeAiAggregateRow({ aggregateKey: 'id:2', aggregate: '高频聚合', aggregateId: 2, requests: 12 }),
  makeAiAggregateRow({ aggregateKey: 'id:1', aggregate: '主聚合', aggregateId: 1, requests: 8 }),
  makeAiAggregateRow({
    aggregateKey: 'hist:旧聚合名',
    aggregate: '旧聚合名',
    aggregateId: null,
    requests: 3,
  }),
];

/* known / partial / unknown / none 四态各一行（AC-03）。 */
const COST_STATE_ROWS = [
  makeAiAggregateRow({
    aggregateKey: 'id:4',
    aggregate: '金额完整聚合',
    aggregateId: 4,
    requests: 6,
    estimatedCost: 0.5,
    costStatus: 'known',
    costEvaluatedRequests: 2,
  }),
  makeAiAggregateRow({
    aggregateKey: 'id:1',
    aggregate: '部分估算聚合',
    estimatedCost: 0.02,
    costStatus: 'partial',
    costPartial: true,
    costEvaluatedRequests: 1,
    costUnknownRequests: 1,
  }),
  makeAiAggregateRow({
    aggregateKey: 'id:2',
    aggregate: '未知费用聚合',
    aggregateId: 2,
    estimatedCost: null,
    costStatus: 'unknown',
    costEvaluatedRequests: 0,
    costUnknownRequests: 2,
  }),
  makeAiAggregateRow({
    aggregateKey: 'id:3',
    aggregate: '未计费聚合',
    aggregateId: 3,
    requests: 2,
    estimatedCost: null,
    costStatus: 'none',
    costEvaluatedRequests: 0,
    costUnknownRequests: 0,
  }),
];

function rowByName(table: HTMLElement, name: string) {
  return within(table)
    .getAllByRole('row')
    .find((row) => row.textContent?.includes(name));
}

describe('聚合明细表（AC-01）', () => {
  it('表出现在渠道明细之前，7 列头顺序正确，首行为请求数最大行', async () => {
    apiMocks.trafficStats.mockResolvedValue(trafficWithAggregates(ORDERED_AGGREGATE_ROWS));
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const table = await screen.findByTestId('ai-aggregates-table');
    expect(screen.getByText('聚合明细')).toBeInTheDocument();
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent)).toEqual([
      '聚合名',
      '请求',
      '失败',
      'Token 合计',
      '预估费用',
      '费用状态',
      '最近调用',
    ]);
    const rows = within(table).getAllByRole('row');
    expect(rows[1].textContent).toContain('高频聚合');
    expect(within(rows[1]).getByText('12')).toBeInTheDocument();
    // 聚合名可截断（渠道列同款样式）。
    expect(within(rows[1]).getByText('高频聚合').className).toContain('truncate');
    // 聚合明细在渠道与模型明细之前（02 §2.1 插入位置）。
    const aggregatePanel = screen.getByText('聚合明细').closest('section');
    const channelPanel = screen.getByText('渠道与模型明细').closest('section');
    expect(aggregatePanel && channelPanel).toBeTruthy();
    expect(
      aggregatePanel!.compareDocumentPosition(channelPanel!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('数字与 Token 列取行字段并按格式渲染', async () => {
    apiMocks.trafficStats.mockResolvedValue(makeTraffic());
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const table = await screen.findByTestId('ai-aggregates-table');
    const row = within(table).getAllByRole('row')[1];
    expect(within(row).getByText('主聚合')).toBeInTheDocument();
    expect(within(row).getByText('8')).toBeInTheDocument();
    expect(within(row).getByText('1')).toBeInTheDocument();
    expect(within(row).getByText('470')).toBeInTheDocument();
  });
});

describe('聚合明细费用四态（AC-03）', () => {
  it('known / partial / unknown / none 四态各自渲染，partial 带「下限」', async () => {
    apiMocks.trafficStats.mockResolvedValue(trafficWithAggregates(COST_STATE_ROWS));
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const table = await screen.findByTestId('ai-aggregates-table');
    const knownRow = rowByName(table, '金额完整聚合');
    const partialRow = rowByName(table, '部分估算聚合');
    const unknownRow = rowByName(table, '未知费用聚合');
    const noneRow = rowByName(table, '未计费聚合');
    expect(knownRow).toBeTruthy();
    expect(within(knownRow!).getByText('$0.50')).toBeInTheDocument();
    expect(within(knownRow!).getByText('金额完整')).toBeInTheDocument();
    expect(within(knownRow!).queryByText('下限')).toBeNull();
    expect(partialRow).toBeTruthy();
    expect(within(partialRow!).getByText('$0.02')).toBeInTheDocument();
    expect(within(partialRow!).getByText('下限')).toBeInTheDocument();
    expect(within(partialRow!).getByText('部分估算')).toBeInTheDocument();
    expect(unknownRow).toBeTruthy();
    expect(within(unknownRow!).getAllByText('费用未知').length).toBe(2);
    expect(noneRow).toBeTruthy();
    expect(within(noneRow!).getByText('—')).toBeInTheDocument();
    expect(within(noneRow!).getByText('未计费')).toBeInTheDocument();
  });
});

describe('聚合明细空态与文案（AC-07）', () => {
  it('有 AI 请求但聚合全部未归属：表渲染空态句与口径句', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({ aggregates: [], unattributedAggregateRequests: 0 }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const table = await screen.findByTestId('ai-aggregates-table');
    // 桌面表格与移动卡片都会渲染空态节点（jsdom 中两者均在 DOM）。
    expect(within(table).getAllByText('当前范围没有可归属的聚合。').length).toBeGreaterThan(0);
    expect(screen.getAllByText('未归属请求不进入聚合明细。').length).toBeGreaterThan(0);
  });

  it('没有 AI 请求时页面级空态，聚合表不出现', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({ ai: makeTrafficAi({ requests: 0, channels: [], series: [], aggregates: [] }) }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(await screen.findByText('还没有 AI 聚合调用')).toBeInTheDocument();
    expect(screen.queryByText('聚合明细')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-aggregates-table')).not.toBeInTheDocument();
  });

  it('新增文案不含「已」字', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({ aggregates: [], unattributedAggregateRequests: 2 }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    const table = await screen.findByTestId('ai-aggregates-table');
    const panel = table.closest('section');
    expect(panel).toBeTruthy();
    expect(within(panel!).queryByText(/已/)).toBeNull();
  });
});

describe('聚合明细页脚（AC-05/AC-06）', () => {
  it('unattributedAggregateRequests > 0 时展示带数字的对账句', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({ ai: makeTrafficAi({ unattributedAggregateRequests: 3 }) }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(
      await screen.findByText('另有 3 次请求无法归属到聚合，未计入本表。'),
    ).toBeInTheDocument();
  });

  it('unattributedAggregateRequests 为 0 时展示口径句', async () => {
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({ ai: makeTrafficAi({ unattributedAggregateRequests: 0 }) }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(await screen.findByText('未归属请求不进入聚合明细。')).toBeInTheDocument();
    expect(screen.queryByText(/另有 \d+ 次请求/)).toBeNull();
  });
});

describe('F10 计费模式中文标签（AI 用量页）', () => {
  it('总费用卡片按中文标签去重并隐藏英文原值', async () => {
    const base = makeTrafficAi();
    const channel = (base.channels as Record<string, unknown>[])[0];
    apiMocks.trafficStats.mockResolvedValue(
      makeTraffic({
        ai: makeTrafficAi({
          channels: [
            { ...channel, billingMode: 'usage' },
            { ...channel, billingMode: 'per_token' },
            { ...channel, billingMode: 'per_request' },
          ],
        }),
      }),
    );
    renderWithProviders(<AiUsageTab />, { route: '/logs?tab=ai' });
    expect(await screen.findByText('计费方式：按量 + 按次')).toBeInTheDocument();
    const card = totalCard();
    expect(within(card).getByText('$0.02')).toBeInTheDocument();
    expect(within(card).queryByText(/usage|per_token|per_request/)).toBeNull();
  });
});

describe('F12 AI 用量范围规范化', () => {
  it('直接带非法 range 回退 24h、replace 清理并保留预算与其他参数', async () => {
    renderWithProviders(
      <>
        <LocationProbe />
        <AiUsageTab />
      </>,
      {
        route:
          '/logs?tab=ai&range=365d&page=2&budgetScope=model&budgetPeriod=month&sampleRange=6h&q=x',
      },
    );
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '24h' }));
    expect(apiMocks.trafficStats).not.toHaveBeenCalledWith({ range: '365d' });
    await waitFor(() =>
      expect(apiMocks.aiUsage).toHaveBeenCalledWith({ scope: 'model', period: 'month' }),
    );
    expect(screen.getByRole('button', { name: '24 小时' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('budgetScope=model');
      expect(search).toContain('budgetPeriod=month');
      expect(search).toContain('sampleRange=6h');
      expect(search).toContain('q=x');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('该页签不支持原时间范围', '使用默认范围：24 小时');
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });

  it('页内切换范围重置 page 且保留预算参数', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <LocationProbe />
        <AiUsageTab />
      </>,
      { route: '/logs?tab=ai&range=7d&page=3&budgetScope=model' },
    );
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '7d' }));
    await user.click(screen.getByRole('button', { name: '30 天' }));
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '30d' }));
    const search = screen.getByTestId('location').textContent || '';
    expect(search).not.toContain('page=');
    expect(search).toContain('range=30d');
    expect(search).toContain('budgetScope=model');
    expect(toastMocks.info).not.toHaveBeenCalled();
  });
});
