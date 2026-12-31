/**
 * 运行详情弹窗角色兜底（Phase 4 批 5，02-ui §3.6）：空名显示「已删除角色」。
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import { RunDetailDialog, RunOutcomeBlock } from './run-card-parts';

function run(agentName: string): AiWorkbenchRunView {
  return {
    id: 9,
    conversationId: 1,
    source: 'chat',
    triggerId: null,
    triggerType: null,
    delivery: null,
    agent: { id: null, name: agentName, reason: 'auto' },
    status: 'completed',
    statusLabel: '完成',
    title: '运行',
    model: 'model',
    error: null,
    interrupted: false,
    summary: null,
    budgetUsage: null,
    usage: { model: 'model', inputTokens: 0, outputTokens: 0, cost: 0, rounds: 1, toolCalls: 0 },
    eventCursor: 0,
    startedBy: 'user',
    startedAt: 1,
    finishedAt: 2,
    createdAt: 1,
  };
}

describe('RunDetailDialog 角色行', () => {
  it('空名显示「已删除角色」', () => {
    render(<RunDetailDialog run={run('')} open onOpenChange={() => {}} />);
    const term = screen.getByText('角色');
    expect(term.nextElementSibling).toHaveTextContent('已删除角色');
  });

  it('非空名原样显示', () => {
    render(<RunDetailDialog run={run('安全审计员')} open onOpenChange={() => {}} />);
    const term = screen.getByText('角色');
    expect(term.nextElementSibling).toHaveTextContent('安全审计员');
  });
});

function budgetRun(
  budgetUsage: Record<string, unknown> | null,
  overrides: Partial<AiWorkbenchRunView> = {},
): AiWorkbenchRunView {
  return {
    ...run('通用助手'),
    status: 'budget_exceeded',
    statusLabel: '预算超限',
    budgetUsage,
    ...overrides,
  };
}

function renderBudget(
  budgetUsage: Record<string, unknown> | null,
  overrides: Partial<AiWorkbenchRunView> = {},
  triggerSource = false,
) {
  return render(
    <RunOutcomeBlock
      run={budgetRun(budgetUsage, overrides)}
      hasCapabilityDisabled={false}
      onRetry={() => {}}
      onOpenDetail={() => {}}
      triggerSource={triggerSource}
    />,
  );
}

function budgetTexts(): string[] {
  return screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
}

const RAW_USAGE = {
  rounds: { used: 8, limit: 10 },
  toolCalls: { used: 20, limit: 20 },
  durationMs: { used: 93231, limit: 240000 },
  tokens: { used: 144749, limit: 200000 },
  exceeded: ['toolCalls'],
  estimated: false,
};

it('用户原始形状只显示触达维度（AC-01）', () => {
  const { container } = renderBudget(RAW_USAGE);
  const block = screen.getByTestId('run-budget-block');
  expect(block.textContent).toContain('预算超限');
  expect(block.textContent).toContain('缩小问题范围后重发');
  expect(budgetTexts()).toEqual(['到达工具调用上限（20 / 20）']);
  const text = block.textContent ?? '';
  for (const banned of [
    'exceeded',
    'estimated',
    'durationMs',
    'tokens',
    'rounds',
    '0 / 0',
    '到达轮次上限',
    '到达时长上限',
    '到达 Token 上限',
    '已',
  ]) {
    expect(text).not.toContain(banned);
  }
  expect(container.querySelector('button')).toBeNull();
  expect(container.querySelector('[tabindex]')).toBeNull();
});

it('多维输入：固定顺序、去重、忽略未知维度、时长取整与 Token 空格（AC-02）', () => {
  renderBudget({
    rounds: { used: 10, limit: 10 },
    toolCalls: { used: 25, limit: 20 },
    durationMs: { used: 93231, limit: 240000 },
    tokens: { used: 200000, limit: 200000 },
    exceeded: ['maxTokens', 'durationSeconds', 'rounds', 'toolCalls', 'toolCalls', 'unknownDim'],
    estimated: true,
  });
  expect(budgetTexts()).toEqual([
    '到达轮次上限（10 / 10）',
    '到达工具调用上限（25 / 20）',
    '到达时长上限（94 / 240 秒）',
    '到达 Token 上限（200000 / 200000）',
  ]);
  const text = screen.getByTestId('run-budget-block').textContent ?? '';
  expect(text).not.toContain('unknownDim');
  expect(text).not.toContain('estimated');
  expect(text).not.toContain('durationMs');
});

it('Token 单维（exceeded 只列 maxTokens）', () => {
  renderBudget({
    rounds: { used: 1, limit: 10 },
    toolCalls: { used: 1, limit: 20 },
    durationMs: { used: 1000, limit: 240000 },
    tokens: { used: 150000, limit: 1000000 },
    exceeded: ['maxTokens'],
  });
  expect(budgetTexts()).toEqual(['到达 Token 上限（150000 / 1000000）']);
});

it('时长向上取整边界与 100 万 Token 长数字', () => {
  const cases: Array<[number, number, string]> = [
    [93231, 240000, '到达时长上限（94 / 240 秒）'],
    [93000, 240000, '到达时长上限（93 / 240 秒）'],
    [600000, 600000, '到达时长上限（600 / 600 秒）'],
    [1800000, 1800000, '到达时长上限（1800 / 1800 秒）'],
  ];
  for (const [used, limit, expected] of cases) {
    const view = renderBudget({
      durationMs: { used, limit },
      exceeded: ['durationSeconds'],
    });
    expect(budgetTexts()).toEqual([expected]);
    view.unmount();
  }
  renderBudget({ tokens: { used: 1000000, limit: 1000000 }, exceeded: ['maxTokens'] });
  expect(budgetTexts()).toEqual(['到达 Token 上限（1000000 / 1000000）']);
});

it('exceeded 缺失时按 used >= limit 兜底（AC-03 ①）', () => {
  renderBudget({
    rounds: { used: 5, limit: 10 },
    toolCalls: { used: 20, limit: 20 },
    durationMs: { used: 600000, limit: 600000 },
    tokens: { used: 1, limit: 200000 },
  });
  expect(budgetTexts()).toEqual(['到达工具调用上限（20 / 20）', '到达时长上限（600 / 600 秒）']);
});

it('空态：exceeded 为空、全未触达、budgetUsage 为 null、仅未知维度', () => {
  const notHit = {
    rounds: { used: 1, limit: 10 },
    toolCalls: { used: 1, limit: 50 },
    durationMs: { used: 1, limit: 600000 },
    tokens: { used: 1, limit: 400000 },
    exceeded: [],
  };
  for (const usage of [notHit, null, { exceeded: ['unknownDim'] }, { exceeded: 'x' }]) {
    const view = renderBudget(usage as Record<string, unknown> | null);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    const block = screen.getByTestId('run-budget-block');
    expect(block.querySelector('ul')).toBeNull();
    expect(block.textContent).toContain('预算超限');
    expect(block.textContent).toContain('缩小问题范围后重发');
    expect(block.textContent).not.toContain('0 / 0');
    view.unmount();
  }
});

it('畸形维度跳过且不崩溃（AC-03 ④）', () => {
  const view = renderBudget(
    {
      rounds: { used: '8', limit: 10 },
      toolCalls: {},
      durationMs: { used: 1500, limit: 0 },
      tokens: { used: Number.NaN, limit: 100 },
      exceeded: ['rounds', 'toolCalls', 'durationSeconds', 'maxTokens'],
    },
    {},
  );
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  expect(screen.getByTestId('run-budget-block').textContent).not.toContain('NaN');
  expect(screen.getByTestId('run-budget-block').textContent).not.toContain('0 / 0');
  view.unmount();
  renderBudget(
    {
      rounds: { used: 10, limit: 10 },
      toolCalls: { used: 20, limit: 20 },
      durationMs: { used: 'bad', limit: 240000 },
      exceeded: ['rounds', 'toolCalls', 'durationSeconds'],
    },
    {},
  );
  expect(budgetTexts()).toEqual(['到达轮次上限（10 / 10）', '到达工具调用上限（20 / 20）']);
});

it('旧行兼容：仅有 current 时回退，缺 limit 跳过', () => {
  renderBudget({
    rounds: { current: 10, limit: 10 },
    toolCalls: { used: 20 },
    exceeded: ['rounds', 'toolCalls'],
  });
  expect(budgetTexts()).toEqual(['到达轮次上限（10 / 10）']);
});

it('触发器来源变体与聊天卡片渲染一致', () => {
  const chat = renderBudget(RAW_USAGE, {}, false);
  const chatText = chat.container.textContent;
  chat.unmount();
  renderBudget(RAW_USAGE, {}, true);
  expect(screen.getByTestId('run-budget-block').textContent).toBe(chatText);
  expect(budgetTexts()).toEqual(['到达工具调用上限（20 / 20）']);
  expect(screen.queryByText(/重试/)).toBeNull();
  expect(screen.queryByText(/下次触发/)).toBeNull();
});
