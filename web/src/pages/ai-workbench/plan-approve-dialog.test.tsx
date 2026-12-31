import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { PlanApproveDialog } from './plan-approve-dialog';
import { planDialogModel, type PlanView, type PlanStep } from './plan-model';

function step(stepNo: number, overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    stepNo,
    proposalId: 10 + stepNo,
    number: `PB-00010${stepNo}`,
    toolName: 'create_trigger',
    title: `步骤 ${stepNo}`,
    status: 'pending',
    statusLabel: '待确认',
    kind: 'create',
    risk: 'write',
    elevated: false,
    requiresConfirm: false,
    hasRefs: false,
    dependsOnStep: null,
    dryRunDeferred: false,
    retryable: false,
    summary: '摘要',
    ...overrides,
  };
}

function view(): PlanView {
  return {
    runId: 7,
    seq: 1,
    status: 'partial',
    statusLabel: '进行到第 1 步',
    stepCount: 3,
    executedCount: 1,
    canApproveAll: true,
    steps: [
      step(1, { status: 'completed', statusLabel: '完成' }),
      step(2, {
        status: 'awaiting_approval',
        statusLabel: '待审批',
        elevated: true,
        requiresConfirm: true,
        title: '新建触发器「每日巡检」',
      }),
      step(3, { status: 'pending', kind: 'update', risk: 'write' }),
    ],
  };
}

describe('整体确认弹窗：文案与清单', () => {
  it('标题 / 正文逐字、只列待处理步骤、动作类别与风险与需二次确认', () => {
    const model = planDialogModel(view());
    renderWithProviders(
      <PlanApproveDialog
        open
        onOpenChange={vi.fn()}
        runId={7}
        title={model.title}
        body={model.body}
        items={model.items}
        confirmRef={{ current: null }}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByRole('alertdialog', { name: '按顺序执行 2 步？' })).toBeInTheDocument();
    expect(
      screen.getByText(
        '将依次执行第 2 到第 3 步，任一步失败即停止，执行完成的步骤不会自动撤销；每一步都会单独写审计。',
      ),
    ).toBeInTheDocument();
    const list = screen.getByRole('list', { name: '将执行的步骤' });
    expect(list).toHaveAttribute('tabindex', '0');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('2. PB-000102 · 新建触发器「每日巡检」');
    expect(items[0]).toHaveTextContent('新建 · 高风险');
    expect(items[0]).toHaveTextContent('需二次确认');
    expect(items[1]).toHaveTextContent('3. PB-000103 · 步骤 3');
    expect(items[1]).toHaveTextContent('修改 · 低风险');
    expect(within(items[1]).queryByText('需二次确认')).toBeNull();
  });
});

describe('整体确认弹窗：焦点与确认绑定', () => {
  it('取消为初始焦点；绑定的运行编号不匹配时不触发确认；确认只在点击时产生并清空绑定', async () => {
    const user = userEvent.setup();
    const model = planDialogModel(view());
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    const confirmRef = { current: { runId: 8 } as { runId: number } | null };
    renderWithProviders(
      <PlanApproveDialog
        open
        onOpenChange={onOpenChange}
        runId={7}
        title={model.title}
        body={model.body}
        items={model.items}
        confirmRef={confirmRef}
        onConfirm={onConfirm}
      />,
    );
    expect(screen.getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(screen.getByTestId('plan-approve-accept'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(confirmRef.current).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    // 正确绑定后点击触发且用后即弃
    confirmRef.current = { runId: 7 };
    onOpenChange.mockClear();
    await user.click(screen.getByTestId('plan-approve-accept'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(confirmRef.current).toBeNull();
  });
});
