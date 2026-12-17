import type { ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AggregateKeyUpdate, AggregateKeyView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { KeyEditDialog } from './key-edit-dialog';

function keyView(overrides: Partial<AggregateKeyView> = {}): AggregateKeyView {
  return {
    id: 3,
    name: '手机',
    remark: '客厅',
    mask: 'sk-…abcd',
    enabled: true,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 0,
    createdAt: '2026-12-01T12:00:00Z',
    quota: { enabled: true, rpm: 60, tpm: 200000, concurrency: 4 },
    budget: null,
    ...overrides,
  };
}

function renderDialog(overrides: Partial<ComponentProps<typeof KeyEditDialog>> = {}) {
  const onSave = vi.fn(async (_input: AggregateKeyUpdate) => undefined);
  const onRotate = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <KeyEditDialog
      open
      onOpenChange={onOpenChange}
      keyView={keyView()}
      aggregateName="家庭 AI 聚合"
      isAi
      names={['手机']}
      pending={false}
      onSave={onSave}
      onRotate={onRotate}
      {...overrides}
    />,
  );
  return { onSave, onRotate, onOpenChange };
}

describe('编辑密钥对话框', () => {
  it('回填名称/备注/配额，只显示掩码且没有密钥值输入', () => {
    renderDialog();
    expect(screen.getByLabelText(/^名称/)).toHaveValue('手机');
    expect(screen.getByLabelText(/^备注/)).toHaveValue('客厅');
    expect(screen.getByLabelText(/^RPM/)).toHaveValue('60');
    expect(screen.getByLabelText(/^TPM/)).toHaveValue('200000');
    expect(screen.getByLabelText(/^并发/)).toHaveValue('4');
    expect(document.body.textContent).toContain('sk-…abcd');
    expect(document.body.textContent).toContain('密钥值不可编辑；需要更换时轮换。');
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('保存提交名称/备注/配额与 budget（无配置时为 null），不提交密钥值', () => {
    const { onSave } = renderDialog();
    fireEvent.change(screen.getByLabelText(/^名称/), { target: { value: '平板' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith({
      name: '平板',
      remark: '客厅',
      quota: { enabled: true, rpm: 60, tpm: 200000, concurrency: 4 },
      budget: null,
    });
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('value');
  });

  it('非 AI 不显示配额与限额分区，也不提交配额/budget', () => {
    const { onSave } = renderDialog({
      isAi: false,
      keyView: keyView({ quota: null, budget: null }),
    });
    expect(screen.queryByRole('group', { name: 'AI 配额' })).toBeNull();
    expect(screen.queryByRole('group', { name: '费用/用量限额' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith({ name: '手机', remark: '客厅' });
  });

  it('轮换入口关闭编辑框并交给面板确认', () => {
    const { onRotate, onOpenChange } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '轮换' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRotate).toHaveBeenCalledWith(expect.objectContaining({ id: 3 }));
  });
});

describe('编辑密钥对话框错误', () => {
  it('空名称本地阻断且不保存', () => {
    const { onSave } = renderDialog();
    fireEvent.change(screen.getByLabelText(/^名称/), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.getByText('名称不能为空')).not.toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('服务端字段错误就近显示并保留输入', async () => {
    const error = new ApiError({
      message: '冲突',
      status: 409,
      fieldErrors: [{ path: 'body.name', message: '同名密钥已存在' }],
    });
    const onSave = vi.fn(async () => {
      throw error;
    });
    renderDialog({ onSave });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('同名密钥已存在')).not.toBeNull();
    expect(screen.getByLabelText(/^名称/)).toHaveValue('手机');
  });

  it('关闭保存中阻止关闭', () => {
    const { onOpenChange } = renderDialog({
      pending: true,
      keyView: keyView({
        budget: { enabled: true, dailyTokens: 500, softPercent: 80, hardAction: 'reject' },
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('switch', { name: '启用密钥限额' })).toBeDisabled();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toBeDisabled();
    expect(screen.getByRole('button', { name: '清空限额' })).toBeDisabled();
  });
});

const fullBudget = {
  enabled: true,
  dailyTokens: 1000,
  monthlyTokens: 2_000_000,
  dailyCost: 1.5,
  monthlyCost: 10,
  softPercent: 90,
  hardAction: 'warn',
} as const;

describe('编辑密钥对话框 · 费用/用量限额回填与关闭', () => {
  it('回填既有 budget 并随保存提交完整对象', () => {
    const { onSave } = renderDialog({ keyView: keyView({ budget: { ...fullBudget } }) });
    expect(screen.getByRole('switch', { name: '启用密钥限额' })).toBeChecked();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toHaveValue('1000');
    expect(screen.getByLabelText(/^每月 Token 上限/)).toHaveValue('2000000');
    expect(screen.getByLabelText(/^每日费用上限/)).toHaveValue('1.5');
    expect(screen.getByLabelText(/^每月费用上限/)).toHaveValue('10');
    expect(screen.getByLabelText(/^软阈值/)).toHaveValue('90');
    expect(screen.getByLabelText(/^硬上限动作/)).toHaveValue('warn');
    expect(screen.getByRole('button', { name: '清空限额' })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith({
      name: '手机',
      remark: '客厅',
      quota: { enabled: true, rpm: 60, tpm: 200000, concurrency: 4 },
      budget: { ...fullBudget },
    });
  });

  it('关闭限额保留数值并提交 enabled=false', () => {
    const { onSave } = renderDialog({ keyView: keyView({ budget: { ...fullBudget } }) });
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    expect(screen.getByLabelText(/^每日 Token 上限/)).toBeDisabled();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toHaveValue('1000');
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        budget: {
          enabled: false,
          dailyTokens: 1000,
          monthlyTokens: 2_000_000,
          dailyCost: 1.5,
          monthlyCost: 10,
          softPercent: 90,
          hardAction: 'warn',
        },
      }),
    );
  });
});

describe('编辑密钥对话框 · 费用/用量限额清空与旧密钥', () => {
  it('清空限额后提示并提交 budget=null；清空后再次开启输入取消清除标记', () => {
    const { onSave } = renderDialog({ keyView: keyView({ budget: { ...fullBudget } }) });
    fireEvent.click(screen.getByRole('button', { name: '清空限额' }));
    expect(screen.getByText('保存后清除限额设置。')).not.toBeNull();
    expect(screen.getByRole('switch', { name: '启用密钥限额' })).not.toBeChecked();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toHaveValue('');
    expect(screen.getByLabelText(/^每日 Token 上限/)).toBeDisabled();
    expect(screen.queryByRole('button', { name: '清空限额' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ budget: null }));

    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    expect(screen.queryByText('保存后清除限额设置。')).toBeNull();
    fireEvent.change(screen.getByLabelText(/^每日费用上限/), { target: { value: '2' } });
    expect(screen.getByRole('button', { name: '清空限额' })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        budget: {
          enabled: true,
          dailyTokens: null,
          monthlyTokens: null,
          dailyCost: 2,
          monthlyCost: null,
          softPercent: 80,
          hardAction: 'reject',
        },
      }),
    );
  });

  it('旧密钥无 budget 视为关闭且四项空，不显示清空按钮', () => {
    const { onSave } = renderDialog({ keyView: keyView({ budget: null }) });
    expect(screen.getByRole('switch', { name: '启用密钥限额' })).not.toBeChecked();
    for (const label of [
      /^每日 Token 上限/,
      /^每月 Token 上限/,
      /^每日费用上限/,
      /^每月费用上限/,
    ]) {
      expect(screen.getByLabelText(label)).toHaveValue('');
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    expect(screen.queryByRole('button', { name: '清空限额' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ budget: null }));
  });
});

describe('编辑密钥对话框 · 费用/用量限额服务端错误', () => {
  it('服务端 body.budget.* 错误就近映射并保留输入；未知路径表单级 alert', async () => {
    const error = new ApiError({
      message: '校验失败',
      status: 422,
      fieldErrors: [
        { path: 'body.budget.dailyCost', message: '服务端费用错误' },
        { path: 'body.budget.dailyTokens', message: 'Token 限额必须是 0–1000000000000 的整数' },
        { path: 'body.budget.other', message: '未知字段错误' },
      ],
    });
    const onSave = vi.fn(async () => {
      throw error;
    });
    renderDialog({ onSave, keyView: keyView({ budget: { ...fullBudget } }) });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('服务端费用错误')).not.toBeNull();
    expect(screen.getByText('Token 限额必须是 0–1000000000000 的整数')).not.toBeNull();
    expect(screen.getByLabelText(/^每日费用上限/)).toHaveValue('1.5');
    const alerts = screen.getAllByRole('alert');
    expect(alerts.some((node) => node.textContent?.includes('未知字段错误'))).toBe(true);
  });

  it('服务端分区级 body.budget 错误显示在限额分区内', async () => {
    const error = new ApiError({
      message: '校验失败',
      status: 422,
      fieldErrors: [{ path: 'body.budget', message: '开启密钥限额时至少填写一项限额' }],
    });
    const onSave = vi.fn(async () => {
      throw error;
    });
    renderDialog({ onSave, keyView: keyView({ budget: { ...fullBudget } }) });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    const group = screen.getByRole('group', { name: '费用/用量限额' });
    expect(await within(group).findByText('开启密钥限额时至少填写一项限额')).not.toBeNull();
  });
});

describe('编辑密钥对话框 · 敏感 DOM、响应式与键盘', () => {
  it('限额分区只读掩码与表单语义：不渲染明文/未知字段，390 单列栅格与语义 token，开关可聚焦切换', () => {
    const raw = keyView({
      mask: '****abcd',
      budget: {
        enabled: true,
        dailyTokens: 10,
        monthlyTokens: null,
        dailyCost: null,
        monthlyCost: null,
        softPercent: 80,
        hardAction: 'reject',
      },
    }) as AggregateKeyView & Record<string, unknown>;
    raw.value = 'SENTINEL-KEY-PLAIN';
    raw.secret = 'SENTINEL-KEY-SECRET';
    const { onSave } = renderDialog({ keyView: raw });
    const group = screen.getByRole('group', { name: '费用/用量限额' });
    expect(group.className).toContain('border-border-soft');
    const grid = group.querySelector('.grid');
    expect(grid?.className).toContain('grid-cols-1');
    expect(grid?.className).toContain('md:grid-cols-2');
    expect(screen.getByLabelText(/^每日 Token 上限/)).toBeEnabled();
    expect(screen.getByLabelText(/^每月费用上限/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^软阈值/)).toHaveValue('80');
    expect(screen.getByLabelText(/^硬上限动作/)).toHaveValue('reject');
    expect(document.body.textContent).toContain('****abcd');
    expect(document.body.textContent).toContain('启用后从后续请求累计，不回算启用前同周期用量。');
    expect(document.body.textContent).not.toContain('SENTINEL-KEY');
    expect(document.querySelector('input[type="password"]')).toBeNull();
    const toggle = screen.getByRole('switch', { name: '启用密钥限额' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    toggle.focus();
    expect(toggle).toHaveFocus();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByLabelText(/^每日 Token 上限/)).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        budget: expect.objectContaining({ enabled: false, dailyTokens: 10 }),
      }),
    );
    const serialized = JSON.stringify(onSave.mock.calls[0][0]);
    expect(serialized).not.toContain('SENTINEL-KEY');
  });
});
