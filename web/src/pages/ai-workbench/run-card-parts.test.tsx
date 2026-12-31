/**
 * 运行详情弹窗角色兜底（Phase 4 批 5，02-ui §3.6）：空名显示「已删除角色」。
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import { RunDetailDialog } from './run-card-parts';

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
