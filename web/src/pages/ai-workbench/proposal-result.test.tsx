/**
 * 「查看结果」按钮改为回调（U5 / S3）：同页目标回调 onOpenResult(key,id)，
 * 空 / 非法 targetId 回调 id=null；原型键 / 未知类型不渲染按钮。
 */
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ProposalActions } from './proposal-actions';
import type { ProposalView } from './workbench-model';
import type { useProposalActions } from './use-proposal-actions';

const actions = {
  pendingId: null,
  submit: vi.fn(),
  refetch: vi.fn(),
} as unknown as ReturnType<typeof useProposalActions>;

function view(overrides: Partial<ProposalView> = {}): ProposalView {
  return {
    id: 1,
    number: 'PB-000001',
    toolName: 'create_output',
    kind: 'create',
    targetType: 'output',
    targetId: '5',
    title: '新建产出',
    summary: '说明',
    risk: 'write',
    elevated: false,
    status: 'completed',
    statusLabel: '完成',
    proposalRevision: 1,
    requiresConfirm: false,
    snapshotReserved: false,
    ...overrides,
  } as ProposalView;
}

describe('查看结果同页回调（U5）', () => {
  it('output 合法编号：点击回调 onOpenResult("output", 5)（不 location.assign）', async () => {
    const user = userEvent.setup();
    const onOpenResult = vi.fn();
    renderWithProviders(
      <ProposalActions
        proposal={view()}
        actions={actions}
        onPrefill={vi.fn()}
        onOpenResult={onOpenResult}
      />,
    );
    const button = screen.getByRole('button', { name: '查看结果' });
    await user.click(button);
    expect(onOpenResult).toHaveBeenCalledWith('output', 5);
  });

  it('trigger 合法编号：回调 onOpenResult("trigger", 12)', async () => {
    const user = userEvent.setup();
    const onOpenResult = vi.fn();
    renderWithProviders(
      <ProposalActions
        proposal={view({ targetType: 'trigger', targetId: '12', toolName: 'create_trigger' })}
        actions={actions}
        onPrefill={vi.fn()}
        onOpenResult={onOpenResult}
      />,
    );
    await user.click(screen.getByRole('button', { name: '查看结果' }));
    expect(onOpenResult).toHaveBeenCalledWith('trigger', 12);
  });
});

describe('查看结果同页回调（U5）：非法与无按钮边界', () => {
  it.each(['007', '', null])(
    'targetId=%s：仍渲染按钮，回调 id=null（回退 /ai）',
    async (targetId) => {
      const user = userEvent.setup();
      const onOpenResult = vi.fn();
      renderWithProviders(
        <ProposalActions
          proposal={view({ targetId })}
          actions={actions}
          onPrefill={vi.fn()}
          onOpenResult={onOpenResult}
        />,
      );
      await user.click(screen.getByRole('button', { name: '查看结果' }));
      expect(onOpenResult).toHaveBeenCalledWith('output', null);
    },
  );

  it('映射外类型 / 原型键不渲染查看结果按钮', () => {
    for (const targetType of ['constructor', '__proto__', 'toString', 'unknown']) {
      const { unmount } = renderWithProviders(
        <ProposalActions proposal={view({ targetType })} actions={actions} onPrefill={vi.fn()} />,
      );
      expect(screen.queryByRole('button', { name: '查看结果' })).toBeNull();
      unmount();
    }
  });

  it('非完成态不渲染查看结果按钮', () => {
    renderWithProviders(
      <ProposalActions
        proposal={view({ status: 'failed', failureKind: null })}
        actions={actions}
        onPrefill={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: '查看结果' })).toBeNull();
  });
});
