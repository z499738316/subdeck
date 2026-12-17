import type { ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { KeyCreateDialog } from './key-create-dialog';

function renderDialog(overrides: Partial<ComponentProps<typeof KeyCreateDialog>> = {}) {
  const onCreate = vi.fn(async () => undefined);
  render(
    <KeyCreateDialog
      open
      onOpenChange={vi.fn()}
      aggregateName="家庭 AI 聚合"
      isAi={false}
      names={[]}
      pending={false}
      onCreate={onCreate}
      {...overrides}
    />,
  );
  return { onCreate };
}

function type(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function typeSecret(value: string) {
  const input = document.querySelector<HTMLInputElement>('input#key-create-value');
  if (!input) throw new Error('missing secret input');
  fireEvent.change(input, { target: { value } });
}

describe('新建密钥对话框', () => {
  it('非 AI 不渲染配额分区，提交 trim 后的名称/备注/密钥值', async () => {
    const { onCreate } = renderDialog();
    expect(screen.queryByRole('group', { name: /AI 配额/ })).toBeNull();
    expect(screen.queryByRole('group', { name: '费用/用量限额' })).toBeNull();
    type(/^名称/, '  手机  ');
    type(/^备注/, '  客厅  ');
    typeSecret('abcdefghijklmnop');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(onCreate).toHaveBeenCalledWith({
      name: '手机',
      remark: '客厅',
      value: 'abcdefghijklmnop',
    });
  });

  it('本地校验空名称、同名与短密钥且不提交', () => {
    const { onCreate } = renderDialog({ names: ['手机'] });
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getByText('名称不能为空')).not.toBeNull();
    type(/^名称/, '手机');
    typeSecret('123');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getByText('同名密钥已存在')).not.toBeNull();
    expect(screen.getByText('密钥需为 16–128 个字符')).not.toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('新建密钥对话框 · AI 配额', () => {
  it('AI 配额默认关闭且输入禁用；开启填 60/200000/4', () => {
    renderDialog({ isAi: true });
    const group = screen.getByRole('group', { name: 'AI 配额' });
    expect(group.textContent).toContain('关闭时不检查、不计数。');
    for (const label of [/^RPM/, /^TPM/, /^并发/]) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    fireEvent.click(screen.getByRole('switch', { name: '启用 AI 配额' }));
    expect(screen.getByLabelText(/^RPM/)).toHaveValue('60');
    expect(screen.getByLabelText(/^TPM/)).toHaveValue('200000');
    expect(screen.getByLabelText(/^并发/)).toHaveValue('4');
    expect(screen.getByLabelText(/^RPM/)).not.toBeDisabled();
  });

  it('AI 配额开启但三项全空时组级报错且不提交', () => {
    const { onCreate } = renderDialog({ isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用 AI 配额' }));
    for (const label of [/^RPM/, /^TPM/, /^并发/]) {
      type(label, '');
    }
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getByText('至少填写一项配额，或关闭配额')).not.toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('AI 合法配额随创建提交', () => {
    const { onCreate } = renderDialog({ isAi: true, names: ['手机'] });
    type(/^名称/, '平板');
    fireEvent.click(screen.getByRole('switch', { name: '启用 AI 配额' }));
    type(/^RPM/, '30');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(onCreate).toHaveBeenCalledWith({
      name: '平板',
      remark: '',
      value: undefined,
      quota: { enabled: true, rpm: 30, tpm: 200000, concurrency: 4 },
      budget: null,
    });
  });
});

describe('新建密钥对话框 · 费用/用量限额', () => {
  it('AI 聚合在 AI 配额后渲染限额分区；初始关闭、字段禁用且提示关闭含义', () => {
    renderDialog({ isAi: true });
    const quota = screen.getByRole('group', { name: 'AI 配额' });
    const budget = screen.getByRole('group', { name: '费用/用量限额' });
    expect(quota.compareDocumentPosition(budget) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('switch', { name: '启用密钥限额' })).not.toBeChecked();
    for (const label of [
      /^每日 Token 上限/,
      /^每月 Token 上限/,
      /^每日费用上限/,
      /^每月费用上限/,
      /^软阈值/,
      /^硬上限动作/,
    ]) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    expect(screen.getByLabelText(/^软阈值/)).toHaveValue('80');
    expect(screen.getByLabelText(/^硬上限动作/)).toHaveValue('reject');
    expect(screen.getByText('关闭时保留数值，不告警、不拦截。')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '清空限额' })).toBeNull();
    expect(screen.getAllByText('整数，留空不限')).toHaveLength(2);
    expect(screen.getAllByText('最多 6 位小数')).toHaveLength(2);
    expect(screen.getByText('50–95，默认 80')).not.toBeNull();
  });

  it('开启后不自动填默认值，显示两条口径提示；关闭保留数值并提交 enabled=false', () => {
    const { onCreate } = renderDialog({ isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    expect(screen.getByLabelText(/^每日 Token 上限/)).not.toBeDisabled();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toHaveValue('');
    expect(screen.getByText('启用后从后续请求累计，不回算启用前同周期用量。')).not.toBeNull();
    expect(screen.getByText('全局预算执行关闭时只计数，不告警、不拦截。')).not.toBeNull();
    type(/^每日 Token 上限/, '1000');
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    expect(screen.getByLabelText(/^每日 Token 上限/)).toBeDisabled();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toHaveValue('1000');
    expect(screen.getByText('关闭时保留数值，不告警、不拦截。')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        budget: {
          enabled: false,
          dailyTokens: 1000,
          monthlyTokens: null,
          dailyCost: null,
          monthlyCost: null,
          softPercent: 80,
          hardAction: 'reject',
        },
      }),
    );
  });
});

describe('新建密钥对话框 · 费用/用量限额提交与错误', () => {
  it('开启但四项全空报分区级错误且不提交', () => {
    const { onCreate } = renderDialog({ isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getByText('开启密钥限额时至少填写一项限额')).not.toBeNull();
    expect(screen.getByText('开启密钥限额时至少填写一项限额').getAttribute('role')).toBe('alert');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('合法值提交 budget 对象：0 合法、最多 6 位小数、软阈值 50、warn', () => {
    const { onCreate } = renderDialog({ isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    type(/^每日 Token 上限/, '0');
    type(/^每月 Token 上限/, '1000000000000');
    type(/^每日费用上限/, '0.123456');
    type(/^每月费用上限/, '1000000000');
    type(/^软阈值/, '50');
    fireEvent.change(screen.getByLabelText(/^硬上限动作/), { target: { value: 'warn' } });
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        budget: {
          enabled: true,
          dailyTokens: 0,
          monthlyTokens: 1_000_000_000_000,
          dailyCost: 0.123456,
          monthlyCost: 1_000_000_000,
          softPercent: 50,
          hardAction: 'warn',
        },
      }),
    );
  });

  it('字段非法时逐项报错并阻断提交', () => {
    const { onCreate } = renderDialog({ isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    type(/^每日 Token 上限/, '-1');
    type(/^每月 Token 上限/, '1.5');
    type(/^每日费用上限/, '0.1234567');
    type(/^每月费用上限/, '-0.1');
    type(/^软阈值/, '49');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(screen.getAllByText('Token 限额必须是 0–1000000000000 的整数')).toHaveLength(2);
    expect(screen.getByText('费用限额最多 6 位小数')).not.toBeNull();
    expect(screen.getByText('费用限额必须是 0–1000000000 的数字')).not.toBeNull();
    expect(screen.getByText('软阈值必须是 50–95 的整数')).not.toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('新建密钥对话框 · 费用/用量限额清空与服务端错误', () => {
  it('清空限额显示提示并提交 budget=null；再次输入取消清除标记', async () => {
    const { onCreate } = renderDialog({ isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    type(/^每日 Token 上限/, '100');
    const clear = screen.getByRole('button', { name: '清空限额' });
    fireEvent.click(clear);
    expect(screen.getByText('保存后清除限额设置。')).not.toBeNull();
    expect(screen.getByRole('switch', { name: '启用密钥限额' })).not.toBeChecked();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toHaveValue('');
    expect(screen.queryByRole('button', { name: '清空限额' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    await vi.waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ budget: null })),
    );
    expect(screen.getByText('保存后清除限额设置。')).not.toBeNull();
  });

  it('服务端字段错误按 body.budget.* 就近映射，未知路径降级表单 alert', async () => {
    const error = new ApiError({
      message: '保存失败',
      status: 422,
      fieldErrors: [
        { path: 'body.budget.dailyTokens', message: '服务端 Token 错误' },
        { path: 'body.budget.unknown', message: '未知预算错误' },
      ],
    });
    const onCreate = vi.fn(async () => {
      throw error;
    });
    renderDialog({ onCreate, isAi: true });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥限额' }));
    type(/^每日 Token 上限/, '100');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(await screen.findByText('服务端 Token 错误')).not.toBeNull();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toHaveValue('100');
    const alerts = screen.getAllByRole('alert');
    expect(alerts.some((node) => node.textContent?.includes('未知预算错误'))).toBe(true);
  });

  it('保存中禁用限额开关、输入与清空按钮', () => {
    renderDialog({ isAi: true, pending: true });
    expect(screen.getByRole('switch', { name: '启用密钥限额' })).toBeDisabled();
    expect(screen.getByLabelText(/^每日 Token 上限/)).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
  });
});

describe('新建密钥对话框 · 服务端错误', () => {
  it('服务端字段错误就近显示且保留输入', async () => {
    const error = new ApiError({
      message: '保存失败',
      status: 409,
      fieldErrors: [{ path: 'body.name', message: '同名密钥已存在' }],
    });
    const onCreate = vi.fn(async () => {
      throw error;
    });
    renderDialog({ onCreate, names: [] });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    expect(await screen.findByText('同名密钥已存在')).not.toBeNull();
    expect(screen.getByLabelText(/^名称/)).toHaveValue('手机');
  });

  it('未知服务端错误显示表单级 alert', async () => {
    const onCreate = vi.fn(async () => {
      throw new Error('网络连接失败');
    });
    renderDialog({ onCreate });
    type(/^名称/, '手机');
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((node) => node.textContent?.includes('网络连接失败'))).toBe(true);
  });
});
